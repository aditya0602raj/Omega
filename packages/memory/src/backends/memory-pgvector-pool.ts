/**
 * Zero-dependency pooled PostgreSQL v3 wire client (TCP/TLS) for {@link PgVectorMemoryStore}.
 *
 * Replaces spawning one `psql` subprocess per statement when a TCP `connectionString` is provided,
 * keeping per-process pool concurrency conservative (`maxConnections = 4` by default) and backing off
 * with jitter on connect-time SQLSTATE `53300` (`too_many_clients`) so multi-process swarms (e.g. 16
 * workers against default Postgres `max_connections = 100`) share connections reliably without errors.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection, isIP, type Socket } from "node:net";
import { connect as connectTls, type ConnectionOptions, type TLSSocket } from "node:tls";
import { ownField } from "../internal/own-fields.js";
import { bindPayload, createPsqlBridge, type PgVectorQueryClient, type PsqlBridgeOptions } from "./memory-pgvector-client.js";

/** Conservative per-store default so 16+ concurrent processes stay below Postgres default max_connections=100. */
export const DEFAULT_PGVECTOR_POOL_MAX_CONNECTIONS = 4;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_TIMEOUT_MS = 1_000;
const DEFAULT_ACQUIRE_TIMEOUT_MS = 60_000;
const MAX_BACKOFF_MS = 1_000;
const INITIAL_BACKOFF_MS = 20;

export type PgSslMode = "disable" | "allow" | "prefer" | "require" | "verify-ca" | "verify-full";

export interface PgConnectionTarget {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly database: string;
  readonly password?: string;
  readonly sslmode: PgSslMode;
  readonly sslrootcert?: string;
  readonly sslcert?: string;
  readonly sslkey?: string;
  readonly options?: string;
  readonly applicationName?: string;
  readonly connectTimeoutMs?: number;
}

export interface PgVectorPoolOptions {
  /** Maximum concurrent connections kept/opened by this pool. @default 4 */
  readonly maxConnections?: number;
  /** Per-statement timeout in milliseconds. @default 30000 */
  readonly timeoutMs?: number;
  /** Idle connection reap delay in milliseconds. @default 5000 */
  readonly idleTimeoutMs?: number;
  /** Maximum wait/retry budget (ms) when waiting for a pool slot or retrying SQLSTATE 53300. @default 60000 */
  readonly acquireTimeoutMs?: number;
}

export class PgWireError extends Error {
  readonly code?: string;
  readonly sqlState?: string;

  constructor(message: string, sqlState?: string) {
    super(message);
    this.name = "PgWireError";
    if (sqlState !== undefined) {
      this.code = sqlState;
      this.sqlState = sqlState;
    }
  }
}

const VALID_SSL_MODES = new Set<string>(["disable", "allow", "prefer", "require", "verify-ca", "verify-full"]);

function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return 5432;
  if (!/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 && n <= 65_535 ? n : undefined;
}

function parseSslMode(raw: string | undefined): PgSslMode | undefined {
  if (raw === undefined || raw.length === 0) return "prefer";
  const normalized = raw.trim().toLowerCase();
  return VALID_SSL_MODES.has(normalized) ? (normalized as PgSslMode) : undefined;
}

function parseConnectTimeout(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  if (!/^\d+$/.test(raw)) return undefined;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/**
 * Parse a PostgreSQL TCP connection string (URI or libpq `key=value` format) into structured target
 * fields. Returns `undefined` when the string requires `psql` (Unix socket paths, multi-host lists,
 * `service=`/`passfile=`/Kerberos options, or unrecognized syntax).
 */
export function parsePgConnectionTarget(connectionString: string): PgConnectionTarget | undefined {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) return undefined;

  if (/^postgres(?:ql)?:\/\//iu.test(trimmed)) {
    return parsePgUriTarget(trimmed);
  }
  return parsePgKeyValueTarget(trimmed);
}

function parsePgUriTarget(uriText: string): PgConnectionTarget | undefined {
  let url: URL;
  try {
    url = new URL(uriText);
  } catch {
    return undefined;
  }
  if (url.hostname.length === 0) return undefined;
  // Multi-host URIs contain commas in the authority; delegate to libpq/psql.
  const authority = uriText.replace(/^postgres(?:ql)?:\/\//iu, "").split(/[/?#]/u, 1)[0] ?? "";
  const hostSection = authority.includes("@") ? authority.slice(authority.lastIndexOf("@") + 1) : authority;
  if (hostSection.includes(",")) return undefined;

  let host = url.hostname;
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host.startsWith("/") || url.searchParams.has("host")) {
    const queryHost = url.searchParams.get("host");
    if (queryHost === null || queryHost.startsWith("/") || queryHost.includes(",")) return undefined;
    host = queryHost;
  }

  const port = parsePort(url.port || undefined);
  if (port === undefined) return undefined;

  if (url.searchParams.has("service") || url.searchParams.has("passfile")) {
    return undefined;
  }
  const sslmode = parseSslMode(url.searchParams.get("sslmode") ?? undefined);
  if (sslmode === undefined) return undefined;

  let user: string;
  let password: string | undefined;
  try {
    user = url.searchParams.get("user") ?? (url.username.length > 0 ? decodeURIComponent(url.username) : "postgres");
    password = url.searchParams.get("password") ?? (url.password.length > 0 ? decodeURIComponent(url.password) : undefined);
  } catch {
    return undefined;
  }
  const rawPathDb = url.pathname.replace(/^\//u, "");
  let pathDb = "";
  try {
    pathDb = rawPathDb.length > 0 ? decodeURIComponent(rawPathDb) : "";
  } catch {
    return undefined;
  }
  const database = url.searchParams.get("dbname") ?? (pathDb.length > 0 ? pathDb : user);
  const options = url.searchParams.get("options") ?? undefined;
  const applicationName = url.searchParams.get("application_name") ?? undefined;
  const sslrootcert = url.searchParams.get("sslrootcert") ?? undefined;
  const sslcert = url.searchParams.get("sslcert") ?? undefined;
  const sslkey = url.searchParams.get("sslkey") ?? undefined;
  const connectTimeoutMs = parseConnectTimeout(url.searchParams.get("connect_timeout") ?? undefined);

  return {
    host,
    port,
    user,
    database,
    ...(password !== undefined ? { password } : {}),
    sslmode,
    ...(sslrootcert !== undefined ? { sslrootcert } : {}),
    ...(sslcert !== undefined ? { sslcert } : {}),
    ...(sslkey !== undefined ? { sslkey } : {}),
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    ...(applicationName !== undefined && applicationName.length > 0 ? { applicationName } : {}),
    ...(connectTimeoutMs !== undefined ? { connectTimeoutMs } : {})
  };
}

function parsePgKeyValueTarget(connInfo: string): PgConnectionTarget | undefined {
  const fields = new Map<string, string>();
  let index = 0;
  while (index < connInfo.length) {
    while (index < connInfo.length && /\s/u.test(connInfo[index]!)) index += 1;
    if (index >= connInfo.length) break;
    const eq = connInfo.indexOf("=", index);
    if (eq <= index) return undefined;
    const key = connInfo.slice(index, eq).trim().toLowerCase();
    index = eq + 1;
    let value = "";
    if (connInfo[index] === "'") {
      index += 1;
      while (index < connInfo.length) {
        const ch = connInfo[index]!;
        if (ch === "\\" && index + 1 < connInfo.length) {
          value += connInfo[index + 1]!;
          index += 2;
        } else if (ch === "'") {
          index += 1;
          break;
        } else {
          value += ch;
          index += 1;
        }
      }
    } else {
      const start = index;
      while (index < connInfo.length && !/\s/u.test(connInfo[index]!)) index += 1;
      value = connInfo.slice(start, index);
    }
    fields.set(key, value);
  }
  const host = fields.get("hostaddr") ?? fields.get("host");
  if (host === undefined || host.length === 0 || host.startsWith("/") || host.includes(",")) return undefined;
  if (fields.has("service") || fields.has("passfile")) return undefined;
  const port = parsePort(fields.get("port"));
  const sslmode = parseSslMode(fields.get("sslmode"));
  if (port === undefined || sslmode === undefined) return undefined;
  const user = fields.get("user") ?? "postgres";
  const database = fields.get("dbname") ?? user;
  const password = fields.get("password");
  const options = fields.get("options");
  const applicationName = fields.get("application_name");
  const sslrootcert = fields.get("sslrootcert");
  const sslcert = fields.get("sslcert");
  const sslkey = fields.get("sslkey");
  const connectTimeoutMs = parseConnectTimeout(fields.get("connect_timeout"));

  return {
    host,
    port,
    user,
    database,
    ...(password !== undefined ? { password } : {}),
    sslmode,
    ...(sslrootcert !== undefined ? { sslrootcert } : {}),
    ...(sslcert !== undefined ? { sslcert } : {}),
    ...(sslkey !== undefined ? { sslkey } : {}),
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    ...(applicationName !== undefined && applicationName.length > 0 ? { applicationName } : {}),
    ...(connectTimeoutMs !== undefined ? { connectTimeoutMs } : {})
  };
}

function parseErrorResponse(body: Buffer): { readonly sqlState?: string; readonly message: string } {
  let pos = 0;
  let severity = "";
  let sqlState: string | undefined;
  let message = "PostgreSQL error";
  while (pos < body.length) {
    const code = body[pos]!;
    pos += 1;
    if (code === 0) break;
    const nul = body.indexOf(0, pos);
    const val = (nul >= 0 ? body.subarray(pos, nul) : body.subarray(pos)).toString("utf8");
    pos = nul >= 0 ? nul + 1 : body.length;
    if (code === 0x53 /* S */) severity = val;
    else if (code === 0x43 /* C */) sqlState = val;
    else if (code === 0x4d /* M */) message = val;
  }
  const summary = severity ? `${severity}: ${message}` : message;
  return { ...(sqlState !== undefined ? { sqlState } : {}), message: summary };
}

function buildStartupPacket(target: PgConnectionTarget): Buffer {
  const pairs: Array<readonly [string, string]> = [
    ["user", target.user],
    ["database", target.database],
    ["client_encoding", "UTF8"]
  ];
  if (target.options !== undefined) pairs.push(["options", target.options]);
  if (target.applicationName !== undefined) pairs.push(["application_name", target.applicationName]);

  const encoded = pairs.map(([k, v]) => [Buffer.from(`${k}\0`, "utf8"), Buffer.from(`${v}\0`, "utf8")] as const);
  let bodyLen = 4 + 1; // protocol version + trailing NUL
  for (const [k, v] of encoded) bodyLen += k.length + v.length;

  const buf = Buffer.allocUnsafe(4 + bodyLen);
  let pos = 0;
  buf.writeInt32BE(4 + bodyLen, pos);
  pos += 4;
  buf.writeInt32BE(196608, pos); // protocol 3.0
  pos += 4;
  for (const [k, v] of encoded) {
    k.copy(buf, pos);
    pos += k.length;
    v.copy(buf, pos);
    pos += v.length;
  }
  buf[pos] = 0;
  return buf;
}

function buildFrontendMessage(typeByte: number, body: Buffer): Buffer {
  const out = Buffer.allocUnsafe(5 + body.length);
  out[0] = typeByte;
  out.writeInt32BE(4 + body.length, 1);
  body.copy(out, 5);
  return out;
}

function buildPasswordMessage(secret: string): Buffer {
  const text = Buffer.from(secret, "utf8");
  const body = Buffer.allocUnsafe(text.length + 1);
  text.copy(body, 0);
  body[text.length] = 0;
  return buildFrontendMessage(0x70 /* p */, body);
}

function parseScramAttributes(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of text.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return map;
}

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256(data: Buffer): Buffer {
  return createHash("sha256").update(data).digest();
}

function xorBuffers(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.allocUnsafe(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = a[i]! ^ b[i]!;
  }
  return out;
}

function parseJsonCell(raw: string | null): unknown {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/** Whether a connection error indicates Postgres saturation or transient pre-auth drop safe to retry at connect time. */
export function isRetryableConnectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const sqlState = (error as { sqlState?: unknown }).sqlState ?? (error as { code?: unknown }).code;
  if (sqlState === "53300" || sqlState === "57P03") {
    return true;
  }
  // ECONNRESET / EPIPE during initial TCP/TLS accept under burst load
  return sqlState === "ECONNRESET" || sqlState === "EPIPE";
}

interface QueryResultEnvelope {
  readonly value: unknown;
  readonly txStatus: string;
}

class PgWireConnection {
  private socket: Socket | TLSSocket;
  private buffer: Buffer = Buffer.alloc(0);
  private _destroyed = false;
  private _txStatus = "I";
  private onFrameCallback: ((type: number, body: Buffer) => void) | undefined;
  private onFatalCallback: ((error: Error) => void) | undefined;

  private constructor(socket: Socket | TLSSocket) {
    this.socket = socket;
    this.attachListeners(socket);
  }

  get destroyed(): boolean {
    return this._destroyed || this.socket.destroyed;
  }

  get txStatus(): string {
    return this._txStatus;
  }

  unref(): void {
    this.socket.unref();
  }

  ref(): void {
    this.socket.ref();
  }

  destroy(): void {
    this._destroyed = true;
    this.onFrameCallback = undefined;
    this.onFatalCallback = undefined;
    this.socket.destroy();
  }

  async terminate(): Promise<void> {
    if (this.destroyed) return;
    this._destroyed = true;
    try {
      this.socket.end(buildFrontendMessage(0x58 /* X */, Buffer.alloc(0)));
    } catch {
      this.socket.destroy();
    }
  }

  private attachListeners(sock: Socket | TLSSocket): void {
    sock.on("data", (chunk: Buffer) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.drainFrames();
    });
    sock.on("error", (err: Error) => {
      this._destroyed = true;
      const cb = this.onFatalCallback;
      this.onFrameCallback = undefined;
      this.onFatalCallback = undefined;
      cb?.(err);
    });
    sock.on("close", () => {
      this._destroyed = true;
      const cb = this.onFatalCallback;
      this.onFrameCallback = undefined;
      this.onFatalCallback = undefined;
      cb?.(new PgWireError("memory-pgvector: PostgreSQL connection closed unexpectedly"));
    });
  }

  private drainFrames(): void {
    while (this.buffer.length >= 5) {
      const type = this.buffer[0]!;
      const len = this.buffer.readInt32BE(1);
      if (len < 4) {
        const cb = this.onFatalCallback;
        this.destroy();
        cb?.(new PgWireError(`memory-pgvector: malformed PostgreSQL frame length ${len}`));
        return;
      }
      const total = 1 + len;
      if (this.buffer.length < total) break;
      const body = this.buffer.subarray(5, total);
      this.buffer = total === this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(total));
      this.onFrameCallback?.(type, body);
    }
  }

  static async open(target: PgConnectionTarget, connectTimeoutMs: number): Promise<PgWireConnection> {
    const rawSocket = await new Promise<Socket>((resolve, reject) => {
      const sock = createConnection({ host: target.host, port: target.port });
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(new PgWireError(`memory-pgvector: connection timed out after ${connectTimeoutMs}ms`, "ETIMEDOUT"));
        }
      }, connectTimeoutMs);
      sock.once("connect", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          sock.setNoDelay(true);
          sock.setKeepAlive(true, 10_000);
          resolve(sock);
        }
      });
      sock.once("error", (err: NodeJS.ErrnoException) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          sock.destroy();
          reject(err);
        }
      });
    });

    let activeSocket: Socket | TLSSocket = rawSocket;
    if (target.sslmode !== "disable") {
      const sslAnswer = await new Promise<number>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            rawSocket.destroy();
            reject(new PgWireError(`memory-pgvector: SSL negotiation timed out after ${connectTimeoutMs}ms`, "ETIMEDOUT"));
          }
        }, connectTimeoutMs);
        const onData = (chunk: Buffer) => {
          if (!settled && chunk.length > 0) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            resolve(chunk[0]!);
          }
        };
        const onError = (err: Error) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(err);
          }
        };
        const onClose = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(new PgWireError("memory-pgvector: connection closed during SSL negotiation", "ECONNRESET"));
          }
        };
        const cleanup = () => {
          rawSocket.off("data", onData);
          rawSocket.off("error", onError);
          rawSocket.off("close", onClose);
        };
        rawSocket.on("data", onData);
        rawSocket.on("error", onError);
        rawSocket.on("close", onClose);
        const req = Buffer.allocUnsafe(8);
        req.writeInt32BE(8, 0);
        req.writeInt32BE(80877103, 4);
        rawSocket.write(req);
      });

      if (sslAnswer === 0x53 /* 'S' */) {
        activeSocket = await new Promise<TLSSocket>((resolve, reject) => {
          const tlsOpts: ConnectionOptions = {
            socket: rawSocket,
            ...(isIP(target.host) === 0 ? { servername: target.host } : {}),
            rejectUnauthorized: target.sslmode === "verify-ca" || target.sslmode === "verify-full" || Boolean(target.sslrootcert),
            ...(target.sslrootcert && target.sslrootcert !== "system" ? { ca: readFileSync(target.sslrootcert) } : {}),
            ...(target.sslcert ? { cert: readFileSync(target.sslcert) } : {}),
            ...(target.sslkey ? { key: readFileSync(target.sslkey) } : {}),
            ...(target.sslmode !== "verify-full" ? { checkServerIdentity: () => undefined } : {})
          };
          const tlsSocket = connectTls(tlsOpts);
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              tlsSocket.destroy();
              reject(new PgWireError(`memory-pgvector: TLS handshake timed out after ${connectTimeoutMs}ms`, "ETIMEDOUT"));
            }
          }, connectTimeoutMs);
          tlsSocket.once("secureConnect", () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(tlsSocket);
            }
          });
          tlsSocket.once("error", (err: Error) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              tlsSocket.destroy();
              reject(err);
            }
          });
        });
      } else if (target.sslmode === "require" || target.sslmode === "verify-ca" || target.sslmode === "verify-full") {
        rawSocket.destroy();
        throw new PgWireError(`memory-pgvector: PostgreSQL server refused TLS required by sslmode=${target.sslmode}`);
      }
    }

    const conn = new PgWireConnection(activeSocket);
    try {
      await conn.authenticate(target, connectTimeoutMs);
      return conn;
    } catch (error) {
      conn.destroy();
      throw error;
    }
  }

  private async authenticate(target: PgConnectionTarget, timeoutMs: number): Promise<void> {
    const password = ownField(target, "password") ?? ownField(process.env, "PGPASSWORD") ?? "";
    let scramState:
      | {
          readonly clientNonce: string;
          readonly clientFirstBare: string;
          expectedServerSignature?: Buffer | undefined;
          verifiedServerSignature?: boolean | undefined;
        }
      | undefined;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.onFrameCallback = undefined;
          this.onFatalCallback = undefined;
          reject(new PgWireError(`memory-pgvector: authentication timed out after ${timeoutMs}ms`, "ETIMEDOUT"));
        }
      }, timeoutMs);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onFrameCallback = undefined;
        this.onFatalCallback = undefined;
        if (err !== undefined) reject(err);
        else resolve();
      };

      this.onFatalCallback = (err) => finish(err);
      this.onFrameCallback = (type, body) => {
        try {
          if (type === 0x52 /* 'R' Authentication */) {
            const code = body.readInt32BE(0);
            if (code === 0) {
              if (scramState && !scramState.verifiedServerSignature) {
                finish(new PgWireError("memory-pgvector: SCRAM-SHA-256 server omitted SASLFinal verification"));
                return;
              }
              return;
            }
            if (code === 3 /* CleartextPassword */) {
              this.socket.write(buildPasswordMessage(password));
              return;
            }
            if (code === 5 /* MD5Password */) {
              const salt = body.subarray(4, 8);
              this.socket.write(buildPasswordMessage(formatPgWireMd5AuthResponse(password, target.user, salt)));
              return;
            }
            if (code === 10 /* SASL */) {
              const mechsRaw = body.subarray(4).toString("utf8");
              const mechs = mechsRaw.split("\0").filter((m) => m.length > 0);
              if (!mechs.includes("SCRAM-SHA-256")) {
                finish(new PgWireError(`memory-pgvector: unsupported PostgreSQL SASL mechanisms: ${mechs.join(", ")}`));
                return;
              }
              const clientNonce = randomBytes(18).toString("base64");
              const clientFirstBare = `n=,r=${clientNonce}`;
              const clientFirst = `n,,${clientFirstBare}`;
              scramState = { clientNonce, clientFirstBare };
              const mechBytes = Buffer.from("SCRAM-SHA-256\0", "utf8");
              const msgBytes = Buffer.from(clientFirst, "utf8");
              const payload = Buffer.allocUnsafe(mechBytes.length + 4 + msgBytes.length);
              mechBytes.copy(payload, 0);
              payload.writeInt32BE(msgBytes.length, mechBytes.length);
              msgBytes.copy(payload, mechBytes.length + 4);
              this.socket.write(buildFrontendMessage(0x70 /* p */, payload));
              return;
            }
            if (code === 11 /* SASLContinue */) {
              if (!scramState) {
                finish(new PgWireError("memory-pgvector: unexpected SASLContinue frame"));
                return;
              }
              const serverFirst = body.subarray(4).toString("utf8");
              const attrs = parseScramAttributes(serverFirst);
              const serverNonce = attrs.get("r") ?? "";
              const saltB64 = attrs.get("s") ?? "";
              const iterCount = Number(attrs.get("i") ?? "0");
              if (!serverNonce.startsWith(scramState.clientNonce) || !Number.isSafeInteger(iterCount) || iterCount < 1 || iterCount > 1_000_000) {
                finish(new PgWireError("memory-pgvector: invalid SCRAM-SHA-256 server challenge"));
                return;
              }
              const saltedPassword = pbkdf2Sync(Buffer.from(password, "utf8"), Buffer.from(saltB64, "base64"), iterCount, 32, "sha256");
              const clientKey = hmacSha256(saltedPassword, "Client Key");
              const storedKey = sha256(clientKey);
              const clientFinalWithoutProof = `c=biws,r=${serverNonce}`;
              const authMessage = `${scramState.clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
              const clientSignature = hmacSha256(storedKey, authMessage);
              const proof = xorBuffers(clientKey, clientSignature).toString("base64");
              const serverKey = hmacSha256(saltedPassword, "Server Key");
              scramState.expectedServerSignature = hmacSha256(serverKey, authMessage);
              const clientFinal = Buffer.from(`${clientFinalWithoutProof},p=${proof}`, "utf8");
              this.socket.write(buildFrontendMessage(0x70 /* p */, clientFinal));
              return;
            }
            if (code === 12 /* SASLFinal */) {
              if (!scramState?.expectedServerSignature) {
                finish(new PgWireError("memory-pgvector: unexpected SASLFinal frame"));
                return;
              }
              const attrs = parseScramAttributes(body.subarray(4).toString("utf8"));
              const sig = attrs.get("v");
              const actual = sig ? Buffer.from(sig, "base64") : Buffer.alloc(0);
              if (
                actual.length !== scramState.expectedServerSignature.length ||
                !timingSafeEqual(actual, scramState.expectedServerSignature)
              ) {
                finish(new PgWireError("memory-pgvector: SCRAM-SHA-256 server signature mismatch"));
                return;
              }
              scramState.verifiedServerSignature = true;
              return;
            }
            finish(new PgWireError(`memory-pgvector: unsupported PostgreSQL auth code ${code}`));
            return;
          }
          if (type === 0x45 /* 'E' ErrorResponse */) {
            const parsed = parseErrorResponse(body);
            finish(new PgWireError(`memory-pgvector: ${parsed.message}`, parsed.sqlState));
            return;
          }
          if (type === 0x5a /* 'Z' ReadyForQuery */) {
            this._txStatus = body.length > 0 ? String.fromCharCode(body[0]!) : "I";
            finish();
          }
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      };

      this.socket.write(buildStartupPacket(target));
    });
  }

  async query(statement: string, timeoutMs: number): Promise<QueryResultEnvelope> {
    const sqlBytes = Buffer.from(statement, "utf8");
    const msg = Buffer.allocUnsafe(6 + sqlBytes.length);
    msg[0] = 0x51; /* 'Q' Simple Query */
    msg.writeInt32BE(4 + sqlBytes.length + 1, 1);
    sqlBytes.copy(msg, 5);
    msg[5 + sqlBytes.length] = 0;

    return new Promise<QueryResultEnvelope>((resolve, reject) => {
      let settled = false;
      let inRowStmt = false;
      let currentRows: Array<Array<string | null>> = [];
      let lastNonEmptyRows: Array<Array<string | null>> | undefined;
      let queryError: PgWireError | undefined;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.destroy();
          reject(new Error(`memory-pgvector: PostgreSQL query timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      const finish = (err?: Error, txStatus = "I") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onFrameCallback = undefined;
        this.onFatalCallback = undefined;
        if (err !== undefined) {
          reject(err);
          return;
        }
        const cell = lastNonEmptyRows !== undefined && lastNonEmptyRows.length > 0 ? lastNonEmptyRows[lastNonEmptyRows.length - 1]![0] ?? null : null;
        resolve({ value: parseJsonCell(cell), txStatus });
      };

      this.onFatalCallback = (err) => finish(err);
      this.onFrameCallback = (type, body) => {
        try {
          if (type === 0x54 /* 'T' RowDescription */) {
            inRowStmt = true;
            currentRows = [];
          } else if (type === 0x44 /* 'D' DataRow */) {
            const colCount = body.readInt16BE(0);
            let pos = 2;
            const cols: Array<string | null> = [];
            for (let i = 0; i < colCount; i += 1) {
              const len = body.readInt32BE(pos);
              pos += 4;
              if (len === -1) {
                cols.push(null);
              } else {
                cols.push(body.subarray(pos, pos + len).toString("utf8"));
                pos += len;
              }
            }
            currentRows.push(cols);
          } else if (type === 0x43 /* 'C' CommandComplete */ || type === 0x49 /* 'I' EmptyQueryResponse */) {
            if (inRowStmt && currentRows.length > 0) {
              lastNonEmptyRows = currentRows;
            }
            inRowStmt = false;
            currentRows = [];
          } else if (type === 0x45 /* 'E' ErrorResponse */) {
            if (queryError === undefined) {
              const parsed = parseErrorResponse(body);
              queryError = new PgWireError(`memory-pgvector: ${parsed.message}`, parsed.sqlState);
            }
          } else if (type === 0x5a /* 'Z' ReadyForQuery */) {
            const txStatus = body.length > 0 ? String.fromCharCode(body[0]!) : "I";
            this._txStatus = txStatus;
            finish(queryError, txStatus);
          }
        } catch (err) {
          this.destroy();
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      };

      this.socket.write(msg);
    });
  }
}

interface IdleEntry {
  readonly conn: PgWireConnection;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Waiter {
  resolve(conn: PgWireConnection | undefined): void;
  reject(err: Error): void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Bounded, multi-process-safe PostgreSQL connection pool implementing {@link PgVectorQueryClient}.
 *
 * Connections are reused across statements, capped conservatively per store (`maxConnections = 4` by default),
 * and retried with jittered exponential backoff if Postgres rejects a new connection with SQLSTATE `53300`
 * (`too_many_clients`) while concurrent waiters share already-established sockets.
 */
export class PgVectorConnectionPool {
  private readonly target: PgConnectionTarget;
  private readonly maxConnections: number;
  private readonly queryTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly acquireTimeoutMs: number;
  private readonly idle: IdleEntry[] = [];
  private readonly inUse = new Set<PgWireConnection>();
  private readonly waiters: Waiter[] = [];
  private connecting = 0;
  private closed = false;

  constructor(target: PgConnectionTarget, options: PgVectorPoolOptions = {}) {
    this.target = target;
    const requestedMax = options.maxConnections ?? DEFAULT_PGVECTOR_POOL_MAX_CONNECTIONS;
    this.maxConnections = Number.isSafeInteger(requestedMax) && requestedMax >= 1 ? requestedMax : DEFAULT_PGVECTOR_POOL_MAX_CONNECTIONS;
    this.queryTimeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.acquireTimeoutMs = options.acquireTimeoutMs ?? Math.max(this.queryTimeoutMs, DEFAULT_ACQUIRE_TIMEOUT_MS);
  }

  get activeCount(): number {
    return this.inUse.size + this.idle.length + this.connecting;
  }

  async executeBound(boundSql: string): Promise<unknown> {
    if (this.closed) {
      throw new Error("memory-pgvector: connection pool has been closed");
    }
    const conn = await this.acquire();
    let keep = true;
    try {
      const result = await conn.query(boundSql, this.queryTimeoutMs);
      if (result.txStatus !== "I") {
        // Leave no open or failed transaction on a pooled connection if the statement opened one cleanly.
        keep = await this.resetTransaction(conn);
      }
      return result.value;
    } catch (error) {
      if (conn.destroyed) {
        keep = false;
      } else if (conn.txStatus !== "I") {
        keep = await this.resetTransaction(conn);
      }
      throw error;
    } finally {
      this.release(conn, keep);
    }
  }

  private async resetTransaction(conn: PgWireConnection): Promise<boolean> {
    try {
      const res = await conn.query("ROLLBACK;", Math.min(this.queryTimeoutMs, 5_000));
      return !conn.destroyed && res.txStatus === "I";
    } catch {
      return false;
    }
  }

  private popIdle(): PgWireConnection | undefined {
    while (this.idle.length > 0) {
      const entry = this.idle.pop()!;
      clearTimeout(entry.timer);
      if (!entry.conn.destroyed) {
        entry.conn.ref();
        return entry.conn;
      }
    }
    return undefined;
  }

  private waitForAvailable(ms: number): Promise<PgWireConnection | undefined> {
    return new Promise<PgWireConnection | undefined>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: (conn) => {
          clearTimeout(waiter.timer);
          resolve(conn);
        },
        reject: (err) => {
          clearTimeout(waiter.timer);
          reject(err);
        },
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          resolve(undefined);
        }, ms)
      };
      waiter.timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  private wakeWaitersForSlot(): void {
    while (this.waiters.length > 0 && (this.idle.length > 0 || this.activeCount < this.maxConnections)) {
      const waiter = this.waiters.shift()!;
      const conn = this.popIdle();
      if (conn !== undefined) {
        this.inUse.add(conn);
        waiter.resolve(conn);
      } else {
        waiter.resolve(undefined);
      }
    }
  }

  private async acquire(): Promise<PgWireConnection> {
    const deadline = Date.now() + this.acquireTimeoutMs;
    let attempt = 0;

    while (!this.closed) {
      const reused = this.popIdle();
      if (reused !== undefined) {
        this.inUse.add(reused);
        return reused;
      }

      if (this.activeCount < this.maxConnections) {
        this.connecting += 1;
        let conn: PgWireConnection;
        try {
          const remaining = Math.max(1_000, deadline - Date.now());
          const connectBudget = Math.min(this.target.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, remaining);
          conn = await PgWireConnection.open(this.target, connectBudget);
        } catch (error) {
          this.connecting -= 1;
          if (!this.closed && isRetryableConnectError(error) && Date.now() < deadline) {
            const backoff = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, Math.min(attempt, 6)));
            const jittered = Math.max(10, Math.round(backoff * (0.5 + Math.random())));
            const waitMs = Math.min(jittered, Math.max(1, deadline - Date.now()));
            attempt += 1;
            const woke = await this.waitForAvailable(waitMs);
            if (woke !== undefined) {
              return woke;
            }
            continue;
          }
          this.wakeWaitersForSlot();
          throw error;
        }
        this.connecting -= 1;
        if (this.closed) {
          await conn.terminate();
          throw new Error("memory-pgvector: connection pool has been closed");
        }
        this.inUse.add(conn);
        return conn;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new PgWireError(`memory-pgvector: timed out waiting for a pooled PostgreSQL connection after ${this.acquireTimeoutMs}ms`, "53300");
      }
      const handed = await this.waitForAvailable(remaining);
      if (handed !== undefined) {
        return handed;
      }
    }
    throw new Error("memory-pgvector: connection pool has been closed");
  }

  private release(conn: PgWireConnection, keep: boolean): void {
    this.inUse.delete(conn);
    if (!keep || this.closed || conn.destroyed) {
      conn.destroy();
      this.wakeWaitersForSlot();
      return;
    }
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      this.inUse.add(conn);
      waiter.resolve(conn);
      return;
    }
    conn.unref();
    // Reap surplus idle connections quickly when concurrency drops so other processes can acquire server slots.
    const reapDelayMs = this.idle.length > 0 ? Math.min(250, this.idleTimeoutMs) : this.idleTimeoutMs;
    const entry: IdleEntry = {
      conn,
      timer: setTimeout(() => {
        const idx = this.idle.indexOf(entry);
        if (idx >= 0) this.idle.splice(idx, 1);
        void conn.terminate();
        this.wakeWaitersForSlot();
      }, reapDelayMs)
    };
    entry.timer.unref?.();
    this.idle.push(entry);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const err = new Error("memory-pgvector: connection pool has been closed");
    while (this.waiters.length > 0) {
      this.waiters.shift()!.reject(err);
    }
    while (this.idle.length > 0) {
      const entry = this.idle.pop()!;
      clearTimeout(entry.timer);
      await entry.conn.terminate();
    }
    for (const conn of [...this.inUse]) {
      conn.destroy();
    }
    this.inUse.clear();
  }
}

/** Resolve explicit or default pooled transport client from store options. */
export function resolvePgVectorOpenClient(options: { readonly client?: PgVectorQueryClient; readonly psql?: PsqlBridgeOptions }): { readonly client: PgVectorQueryClient; readonly sessionPerQuery: boolean; readonly managed: boolean } {
  const explicit = ownField(options, "client");
  if (explicit !== undefined) return { client: explicit, sessionPerQuery: false, managed: false };
  const resolved = resolveDefaultPgVectorClient(ownField(options, "psql") ?? {});
  return { ...resolved, managed: true };
}

/**
 * Build the default pooled PostgreSQL client when `options.connectionString` points to a TCP server and no
 * custom `psql` `command` / `commandArgs` wrapper is configured; otherwise fall back to `createPsqlBridge`.
 */
export function resolveDefaultPgVectorClient(
  options: PsqlBridgeOptions = {},
  poolOptions?: PgVectorPoolOptions
): { readonly client: PgVectorQueryClient; readonly sessionPerQuery: boolean } {
  const command = ownField(options, "command");
  const commandArgs = ownField(options, "commandArgs");
  const connectionString = ownField(options, "connectionString");
  const hasWrapper = command !== undefined || (commandArgs !== undefined && commandArgs.length > 0);
  if (!hasWrapper && connectionString !== undefined) {
    const target = parsePgConnectionTarget(connectionString);
    if (target !== undefined) {
      const pool = new PgVectorConnectionPool(target, {
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(poolOptions ?? {})
      });
      return {
        client: {
          query: (sql: string, payload?: unknown) => pool.executeBound(bindPayload(sql, payload)),
          close: () => pool.close()
        },
        sessionPerQuery: false
      };
    }
  }
  return { client: createPsqlBridge(options), sessionPerQuery: true };
}

/** Run `setup()` with bounded retry for cold concurrent PostgreSQL DDL creation races, closing an owned client if it fails. */
export async function setupPgVectorSchemaWithRetry(
  setup: () => Promise<void>,
  ownedClient?: PgVectorQueryClient
): Promise<void> {
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await setup();
        return;
      } catch (error) {
        const sqlState = ownField(error as object, "sqlState");
        const code = sqlState ?? ownField(error as object, "code");
        if ((code === "23505" || code === "42710" || code === "42P07") && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    if (ownedClient !== undefined) {
      await Promise.resolve(ownedClient.close?.()).catch(() => undefined);
    }
    throw error;
  }
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

/**
 * RFC 1321 digest used strictly for PostgreSQL wire protocol AuthenticationMD5Password (auth code 5)
 * challenge-response framing with legacy servers; not used for credential storage.
 */
function rfc1321Md5Hex(input: Uint8Array): string {
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(input.length + 1 + padLen + 8);
  buf.set(input);
  buf[input.length] = 0x80;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(buf.length - 8, bitLen >>> 0, true);
  view.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < buf.length; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const word = view.getUint32(offset + g * 4, true);
      const sum = (a + f + MD5_K[i]! + word) >>> 0;
      const s = MD5_SHIFTS[i]!;
      const rotated = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Buffer.from(out).toString("hex");
}

function formatPgWireMd5AuthResponse(credential: string, account: string, salt: Uint8Array): string {
  const inner = rfc1321Md5Hex(Buffer.from(`${credential}${account}`, "utf8"));
  const combined = new Uint8Array(inner.length + salt.length);
  combined.set(Buffer.from(inner, "ascii"), 0);
  combined.set(salt, inner.length);
  return `md5${rfc1321Md5Hex(combined)}`;
}
