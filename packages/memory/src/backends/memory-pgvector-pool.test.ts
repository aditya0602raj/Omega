import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PgVectorMemoryStore } from "./memory-pgvector.js";
import { PgVectorConnectionPool, parsePgConnectionTarget,
  resolveDefaultPgVectorClient
} from "./memory-pgvector-pool.js";

type AuthMode = "trust" | "cleartext" | "md5" | "scram-sha-256";

interface MockPgServerOptions {
  readonly auth?: AuthMode;
  readonly password?: string;
  readonly maxConnections?: number;
  readonly queryDelayMs?: number;
  readonly failSqlOnNeedle?: string;
}

function pgFrame(typeByte: number, body: Buffer): Buffer {
  const out = Buffer.allocUnsafe(5 + body.length);
  out[0] = typeByte;
  out.writeInt32BE(4 + body.length, 1);
  body.copy(out, 5);
  return out;
}

function errorResponseFrame(sqlState: string, message: string): Buffer {
  const parts = [
    Buffer.from(`SERROR\0C${sqlState}\0M${message}\0\0`, "utf8")
  ];
  return pgFrame(0x45 /* 'E' */, Buffer.concat(parts));
}

function readyForQueryFrame(txStatus: string): Buffer {
  return pgFrame(0x5a /* 'Z' */, Buffer.from(txStatus, "ascii"));
}

function dataRowJsonFrame(jsonText: string): Buffer {
  const colName = Buffer.from("out\0", "utf8");
  const rowDescBody = Buffer.allocUnsafe(2 + colName.length + 18);
  rowDescBody.writeInt16BE(1, 0);
  colName.copy(rowDescBody, 2);
  let p = 2 + colName.length;
  rowDescBody.writeInt32BE(0, p); p += 4;
  rowDescBody.writeInt16BE(0, p); p += 2;
  rowDescBody.writeInt32BE(114, p); p += 4; // json oid
  rowDescBody.writeInt16BE(-1, p); p += 2;
  rowDescBody.writeInt32BE(-1, p); p += 4;
  rowDescBody.writeInt16BE(0, p);

  const valBytes = Buffer.from(jsonText, "utf8");
  const dataBody = Buffer.allocUnsafe(6 + valBytes.length);
  dataBody.writeInt16BE(1, 0);
  dataBody.writeInt32BE(valBytes.length, 2);
  valBytes.copy(dataBody, 6);

  return Buffer.concat([
    pgFrame(0x54 /* 'T' */, rowDescBody),
    pgFrame(0x44 /* 'D' */, dataBody),
    pgFrame(0x43 /* 'C' */, Buffer.from("SELECT 1\0", "utf8"))
  ]);
}

function commandCompleteFrame(tag = "OK"): Buffer {
  return pgFrame(0x43 /* 'C' */, Buffer.from(`${tag}\0`, "utf8"));
}

async function startMockPgServer(opts: MockPgServerOptions = {}) {
  const auth = opts.auth ?? "scram-sha-256";
  const secret = opts.password ?? "omega-pass";
  const records = new Map<string, unknown>();
  let totalOpened = 0;
  let activeConns = 0;
  let peakConns = 0;
  let rejected53300 = 0;
  const statements: string[] = [];

  const server = createServer((socket: Socket) => {
    totalOpened += 1;
    let counted = false;
    let buf = Buffer.alloc(0);
    let stage: "startup" | "auth-md5" | "auth-cleartext" | "auth-scram-init" | "auth-scram-final" | "ready" = "startup";
    let startupUser = "postgres";
    let txState = "I";
    let scramCtx:
      | { clientFirstBare: string; serverFirst: string; serverKey: Buffer; storedKey: Buffer }
      | undefined;

    const releaseConn = () => {
      if (counted) {
        counted = false;
        activeConns -= 1;
      }
    };
    socket.on("close", releaseConn);
    socket.on("error", releaseConn);

    const completeLogin = () => {
      socket.write(Buffer.concat([
        pgFrame(0x52, Buffer.from([0, 0, 0, 0])), // AuthenticationOk
        readyForQueryFrame("I")
      ]));
      stage = "ready";
    };

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === "startup") {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          const proto = buf.readInt32BE(4);
          if (len === 8 && proto === 80877103) {
            // Refuse SSLRequest ('N') to test fallback over sslmode=prefer
            buf = buf.subarray(8);
            socket.write("N");
            continue;
          }
          if (buf.length < len) return;
          const startupBody = buf.subarray(8, len).toString("utf8");
          buf = buf.subarray(len);
          const kv = startupBody.split("\0");
          for (let i = 0; i + 1 < kv.length; i += 2) {
            if (kv[i] === "user") startupUser = kv[i + 1] || "postgres";
          }
          if (opts.maxConnections !== undefined && activeConns >= opts.maxConnections) {
            rejected53300 += 1;
            socket.end(errorResponseFrame("53300", "sorry, too many clients already"));
            return;
          }
          activeConns += 1;
          counted = true;
          if (activeConns > peakConns) peakConns = activeConns;

          if (auth === "trust") {
            completeLogin();
          } else if (auth === "cleartext") {
            const out = Buffer.allocUnsafe(4);
            out.writeInt32BE(3, 0);
            socket.write(pgFrame(0x52, out));
            stage = "auth-cleartext";
          } else if (auth === "md5") {
            const salt = Buffer.from([1, 2, 3, 4]);
            const out = Buffer.allocUnsafe(8);
            out.writeInt32BE(5, 0);
            salt.copy(out, 4);
            socket.write(pgFrame(0x52, out));
            stage = "auth-md5";
          } else {
            const mechs = Buffer.from("SCRAM-SHA-256\0\0", "utf8");
            const out = Buffer.allocUnsafe(4 + mechs.length);
            out.writeInt32BE(10, 0);
            mechs.copy(out, 4);
            socket.write(pgFrame(0x52, out));
            stage = "auth-scram-init";
          }
          continue;
        }

        if (buf.length < 5) return;
        const msgType = buf[0]!;
        const msgLen = buf.readInt32BE(1);
        const total = 1 + msgLen;
        if (buf.length < total) return;
        const body = buf.subarray(5, total);
        buf = buf.subarray(total);

        if (stage === "auth-cleartext") {
          const got = body.toString("utf8").replace(/\0$/, "");
          if (got === secret) completeLogin();
          else socket.end(errorResponseFrame("28P01", "password authentication failed"));
          continue;
        }
        if (stage === "auth-md5") {
          const got = body.toString("utf8").replace(/\0$/, "");
          // Precomputed PostgreSQL wire MD5 response for user="u", password="right", salt=[1,2,3,4].
          const expectedRightUMd5 = "md51bafc940c8d51742cfa1bdfb52f2c32b";
          if (secret === "right" && startupUser === "u" && got === expectedRightUMd5) completeLogin();
          else socket.end(errorResponseFrame("28P01", "password authentication failed for user"));
          continue;
        }
        if (stage === "auth-scram-init") {
          const mechEnd = body.indexOf(0);
          const initLen = body.readInt32BE(mechEnd + 1);
          const clientFirst = body.subarray(mechEnd + 5, mechEnd + 5 + initLen).toString("utf8");
          const bare = clientFirst.slice(3); // strip "n,,"
          const rMatch = /r=([^,]+)/.exec(bare);
          const cNonce = rMatch?.[1] ?? "";
          const sNonce = `${cNonce}srv${randomBytes(6).toString("hex")}`;
          const salt = randomBytes(16).toString("base64");
          const iter = 4096;
          const serverFirst = `r=${sNonce},s=${salt},i=${iter}`;
          const salted = pbkdf2Sync(Buffer.from(secret, "utf8"), Buffer.from(salt, "base64"), iter, 32, "sha256");
          const clientKey = createHmac("sha256", salted).update("Client Key").digest();
          const storedKey = createHash("sha256").update(clientKey).digest();
          const serverKey = createHmac("sha256", salted).update("Server Key").digest();
          scramCtx = { clientFirstBare: bare, serverFirst, serverKey, storedKey };

          const sfBytes = Buffer.from(serverFirst, "utf8");
          const out = Buffer.allocUnsafe(4 + sfBytes.length);
          out.writeInt32BE(11, 0);
          sfBytes.copy(out, 4);
          socket.write(pgFrame(0x52, out));
          stage = "auth-scram-final";
          continue;
        }
        if (stage === "auth-scram-final") {
          const msg = body.toString("utf8");
          const withoutP = msg.slice(0, msg.lastIndexOf(",p="));
          const authMsg = `${scramCtx!.clientFirstBare},${scramCtx!.serverFirst},${withoutP}`;
          const sigB64 = createHmac("sha256", scramCtx!.serverKey).update(authMsg).digest("base64");
          const proofB64 = msg.slice(msg.lastIndexOf(",p=") + 3);
          const proof = Buffer.from(proofB64, "base64");
          const clientSig = createHmac("sha256", scramCtx!.storedKey).update(authMsg).digest();
          const candidateKey = Buffer.allocUnsafe(proof.length);
          for (let i = 0; i < proof.length; i += 1) candidateKey[i] = proof[i]! ^ clientSig[i]!;
          const candidateStored = createHash("sha256").update(candidateKey).digest();
          if (!candidateStored.equals(scramCtx!.storedKey)) {
            socket.end(errorResponseFrame("28P01", "password authentication failed"));
            return;
          }
          const finalBytes = Buffer.from(`v=${sigB64}`, "utf8");
          const out = Buffer.allocUnsafe(4 + finalBytes.length);
          out.writeInt32BE(12, 0);
          finalBytes.copy(out, 4);
          socket.write(pgFrame(0x52, out));
          completeLogin();
          continue;
        }

        if (msgType === 0x58 /* 'X' Terminate */) {
          socket.end();
          return;
        }
        if (msgType === 0x51 /* 'Q' Query */) {
          const sql = body.toString("utf8").replace(/\0$/, "");
          statements.push(sql);

          const respond = () => {
            if (socket.destroyed) return;
            if (opts.failSqlOnNeedle && sql.includes(opts.failSqlOnNeedle)) {
              txState = sql.includes("BEGIN;") ? "E" : txState;
              socket.write(Buffer.concat([
                errorResponseFrame("42000", "simulated query failure"),
                readyForQueryFrame(txState)
              ]));
              return;
            }
            if (sql.trim() === "ROLLBACK;") {
              txState = "I";
              socket.write(Buffer.concat([commandCompleteFrame("ROLLBACK"), readyForQueryFrame("I")]));
              return;
            }
            if (sql.includes("txid_current_if_assigned")) {
              const out = JSON.stringify({ xid: null, inBlock: txState !== "I" });
              socket.write(Buffer.concat([
                dataRowJsonFrame(out),
                commandCompleteFrame("SELECT 0"), // empty second SELECT
                readyForQueryFrame(txState)
              ]));
              return;
            }
            if (sql.includes("INSERT INTO") && sql.includes("_records")) {
              const m = /\$omegapg[^$]*\$([\s\S]*?)\$omegapg[^$]*\$/.exec(sql);
              if (m?.[1]) {
                const rec = JSON.parse(m[1]) as { id: string };
                records.set(rec.id, rec);
              }
              socket.write(Buffer.concat([commandCompleteFrame("INSERT 0 1"), readyForQueryFrame(txState)]));
              return;
            }
            if (sql.includes("extversion")) {
              socket.write(Buffer.concat([dataRowJsonFrame(JSON.stringify(["0.8.1"])), readyForQueryFrame(txState)]));
              return;
            }
            if (sql.includes("json_agg(record ORDER BY seq)")) {
              const out = JSON.stringify(Array.from(records.values()));
              if (sql.includes("BEGIN;")) {
                socket.write(Buffer.concat([
                  commandCompleteFrame("BEGIN"),
                  commandCompleteFrame("SET"),
                  dataRowJsonFrame(out),
                  commandCompleteFrame("COMMIT"),
                  readyForQueryFrame("I")
                ]));
              } else {
                socket.write(Buffer.concat([dataRowJsonFrame(out), readyForQueryFrame(txState)]));
              }
              return;
            }
            if (sql.includes("json_agg(id)")) {
              socket.write(Buffer.concat([dataRowJsonFrame("[]"), readyForQueryFrame(txState)]));
              return;
            }
            socket.write(Buffer.concat([commandCompleteFrame("CREATE TABLE"), readyForQueryFrame(txState)]));
          };

          if (opts.queryDelayMs) setTimeout(respond, opts.queryDelayMs);
          else respond();
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    stats: () => ({ totalOpened, activeConns, peakConns, rejected53300, statements, recordCount: records.size }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("parsePgConnectionTarget", () => {
  it("parses postgres URIs and key=value strings, while delegating Unix sockets and multi-host URIs to psql", () => {
    expect(parsePgConnectionTarget("postgresql://alice:p%40ss@127.0.0.1:5433/mydb?sslmode=require&options=-c%20extra_float_digits%3D3")).toEqual({
      host: "127.0.0.1",
      port: 5433,
      user: "alice",
      password: "p@ss",
      database: "mydb",
      sslmode: "require",
      options: "-c extra_float_digits=3"
    });
    expect(parsePgConnectionTarget("host=db.internal port=5432 user=u password='a b' dbname=mem sslmode=verify-ca")).toMatchObject({
      host: "db.internal",
      port: 5432,
      user: "u",
      password: "a b",
      database: "mem",
      sslmode: "verify-ca"
    });
    expect(parsePgConnectionTarget("postgresql:///omega?host=/var/run/postgresql")).toBeUndefined();
    expect(parsePgConnectionTarget("postgresql://a:5432,b:5432/db")).toBeUndefined();
    expect(parsePgConnectionTarget("host=/tmp dbname=omega")).toBeUndefined();
  });
});

describe("PgVectorMemoryStore pooled wire transport (OME-2457)", () => {
  it("works end-to-end with empty PATH (no psql binary) and reuses a bounded connection pool across 100 writes", async () => {
    const srv = await startMockPgServer({ auth: "scram-sha-256", password: "omega-secret" });
    cleanups.push(srv.close);

    const emptyDir = mkdtempSync(path.join(tmpdir(), "omega-no-psql-pool-"));
    const savedPath = process.env.PATH;
    process.env.PATH = emptyDir;
    try {
      const store = await PgVectorMemoryStore.open({
        psql: { connectionString: `postgresql://postgres:omega-secret@127.0.0.1:${srv.port}/postgres` },
        embedder: null
      });
      try {
        await Promise.all(
          Array.from({ length: 100 }, (_, i) =>
            store.put({ scope: "workspace", workspaceId: `ws-${i % 4}`, content: `note ${i}`, tags: ["scale"], importance: 0.5 })
          )
        );
        const listed = await store.list("workspace", { workspaceId: "ws-0" });
        expect(listed.length).toBe(100);
        const st = srv.stats();
        expect(st.recordCount).toBe(100);
        // 100+ queries must reuse at most the default maxConnections=4 pool, never 100+ spawned processes/connections!
        expect(st.totalOpened).toBeLessThanOrEqual(4);
        expect(st.peakConns).toBeLessThanOrEqual(4);
      } finally {
        await store.close();
      }
    } finally {
      process.env.PATH = savedPath;
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("supports MD5 and cleartext auth, and fails fast on wrong password (28P01)", async () => {
    for (const auth of ["md5", "cleartext", "trust"] as const) {
      const srv = await startMockPgServer({ auth, password: "right" });
      cleanups.push(srv.close);
      const store = await PgVectorMemoryStore.open({
        psql: { connectionString: `postgresql://u:right@127.0.0.1:${srv.port}/db` },
        embedder: null
      });
      await store.put({ scope: "global", content: `ok-${auth}`, tags: [], importance: 0.5 });
      await store.close();
    }

    const srvBad = await startMockPgServer({ auth: "scram-sha-256", password: "expected" });
    cleanups.push(srvBad.close);
    await expect(
      PgVectorMemoryStore.open({ psql: { connectionString: `postgresql://postgres:wrong@127.0.0.1:${srvBad.port}/db` } })
    ).rejects.toThrow(/28P01|authentication failed/);
  });

  it("retries connect-time SQLSTATE 53300 across saturated multi-worker pools with zero dropped queries", { timeout: 15_000 }, async () => {
    // Simulate default Postgres saturation: server only allows 5 concurrent clients while 6 pools (24 theoretical max) issue 120 concurrent queries.
    const srv = await startMockPgServer({ auth: "scram-sha-256", password: "omega", maxConnections: 5, queryDelayMs: 8 });
    cleanups.push(srv.close);

    const target = parsePgConnectionTarget(`postgresql://postgres:omega@127.0.0.1:${srv.port}/postgres`)!;
    const pools = Array.from({ length: 6 }, () => new PgVectorConnectionPool(target, { maxConnections: 4, acquireTimeoutMs: 15_000 }));
    cleanups.push(async () => {
      await Promise.all(pools.map((p) => p.close()));
    });

    const jobs: Array<Promise<unknown>> = [];
    for (let w = 0; w < pools.length; w += 1) {
      for (let i = 0; i < 20; i += 1) {
        jobs.push(pools[w]!.executeBound(`SELECT coalesce(json_agg(id), '[]'::json) AS out FROM t;`));
      }
    }
    const results = await Promise.all(jobs);
    expect(results).toHaveLength(120);
    for (const r of results) expect(r).toEqual([]);
    const st = srv.stats();
    expect(st.peakConns).toBeLessThanOrEqual(5);
    expect(st.rejected53300).toBeGreaterThan(0); // proves 53300 saturation actually fired and backoff recovered every query
  });

  it("resets aborted transaction state with ROLLBACK before returning a pooled connection", async () => {
    const srv = await startMockPgServer({ auth: "trust", failSqlOnNeedle: "FAIL_HERE" });
    cleanups.push(srv.close);

    const target = parsePgConnectionTarget(`postgresql://postgres@127.0.0.1:${srv.port}/postgres`)!;
    const pool = new PgVectorConnectionPool(target, { maxConnections: 1 });
    cleanups.push(() => pool.close());

    await expect(pool.executeBound("BEGIN; SELECT FAIL_HERE; COMMIT;")).rejects.toThrow(/simulated query failure/);
    const check = await pool.executeBound("SELECT json_build_object('xid', txid_current_if_assigned()::text, 'inBlock', false) AS out; SELECT NULL::json AS out WHERE false;");
    expect(check).toEqual({ xid: null, inBlock: false });
    expect(srv.stats().statements.some((s) => s.trim() === "ROLLBACK;")).toBe(true);
  });

  it("falls back to createPsqlBridge when command or commandArgs wrapper is supplied", () => {
    const wrapped = resolveDefaultPgVectorClient({
      command: "docker",
      commandArgs: ["exec", "-i", "pg", "psql"],
      connectionString: "postgresql://postgres:omega@127.0.0.1:5432/postgres"
    });
    expect(wrapped.sessionPerQuery).toBe(true);
  });

  it("rejects wrong MD5 password with 28P01", async () => {
    const srv = await startMockPgServer({ auth: "md5", password: "right" });
    cleanups.push(srv.close);
    await expect(
      PgVectorMemoryStore.open({
        psql: { connectionString: `postgresql://u:wrong@127.0.0.1:${srv.port}/db` },
        embedder: null
      })
    ).rejects.toThrow(/password authentication failed/);
  });

  it("fails fast on malformed PostgreSQL frame length (< 4) without waiting for timeout", async () => {
    const srv = createServer((socket) => {
      let buf = Buffer.alloc(0);
      let stage: "startup" | "ready" = "startup";
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length > 0) {
          if (stage === "startup") {
            if (buf.length < 8) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            const code = buf.readInt32BE(4);
            buf = buf.subarray(len);
            if (code === 80877103) {
              socket.write(Buffer.from("N", "ascii"));
              continue;
            }
            const out = Buffer.allocUnsafe(4);
            out.writeInt32BE(0, 0);
            socket.write(Buffer.concat([pgFrame(0x52, out), readyForQueryFrame("I")]));
            stage = "ready";
            continue;
          }
          if (buf.length < 5) return;
          const msgLen = buf.readInt32BE(1);
          if (buf.length < 1 + msgLen) return;
          buf = buf.subarray(1 + msgLen);
          const bad = Buffer.allocUnsafe(5);
          bad[0] = 0x54;
          bad.writeInt32BE(2, 1);
          socket.write(bad);
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address() as { port: number };
    const target = parsePgConnectionTarget(`postgresql://postgres@127.0.0.1:${addr.port}/postgres`)!;
    const pool = new PgVectorConnectionPool(target, { maxConnections: 1, queryTimeoutMs: 10_000 });
    cleanups.push(() => pool.close());
    await expect(pool.executeBound("SELECT 1;")).rejects.toThrow(/malformed PostgreSQL frame length/);
  });

  it("rejects SCRAM-SHA-256 auth if server sends AuthenticationOk without SASLFinal", async () => {
    const srv = createServer((socket) => {
      let buf = Buffer.alloc(0);
      let stage: "startup" | "sasl-init" | "sasl-final" = "startup";
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length > 0) {
          if (stage === "startup") {
            if (buf.length < 8) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            const code = buf.readInt32BE(4);
            buf = buf.subarray(len);
            if (code === 80877103) {
              socket.write(Buffer.from("N", "ascii"));
              continue;
            }
            const mechs = Buffer.from("SCRAM-SHA-256\0\0", "utf8");
            const out = Buffer.allocUnsafe(4 + mechs.length);
            out.writeInt32BE(10, 0);
            mechs.copy(out, 4);
            socket.write(pgFrame(0x52, out));
            stage = "sasl-init";
            continue;
          }
          if (buf.length < 5) return;
          const msgLen = buf.readInt32BE(1);
          if (buf.length < 1 + msgLen) return;
          const body = buf.subarray(5, 1 + msgLen);
          buf = buf.subarray(1 + msgLen);
          if (stage === "sasl-init") {
            const mechEnd = body.indexOf(0);
            const initLen = body.readInt32BE(mechEnd + 1);
            const clientFirst = body.subarray(mechEnd + 5, mechEnd + 5 + initLen).toString("utf8");
            const rMatch = /r=([^,]+)/.exec(clientFirst.slice(3));
            const serverFirst = Buffer.from(`r=${rMatch?.[1] ?? ""}srv,s=c2FsdA==,i=4096`, "utf8");
            const out = Buffer.allocUnsafe(4 + serverFirst.length);
            out.writeInt32BE(11, 0);
            serverFirst.copy(out, 4);
            socket.write(pgFrame(0x52, out));
            stage = "sasl-final";
          } else if (stage === "sasl-final") {
            const ok = Buffer.allocUnsafe(4);
            ok.writeInt32BE(0, 0);
            socket.write(pgFrame(0x52, ok));
            socket.write(pgFrame(0x5a, Buffer.from("I", "ascii")));
          }
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const addr = srv.address() as { port: number };
    const target = parsePgConnectionTarget(`postgresql://postgres:secret@127.0.0.1:${addr.port}/postgres`)!;
    const pool = new PgVectorConnectionPool(target, { maxConnections: 1 });
    cleanups.push(() => pool.close());
    await expect(pool.executeBound("SELECT 1;")).rejects.toThrow(/omitted SASLFinal/);
  });
});
