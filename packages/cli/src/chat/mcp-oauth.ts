import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generatePkce, safeStateEqual } from "../connect/oauth-flow.js";
import { RedactedSecret } from "../connect/redacted-secret.js";
import {
  appendMcpOAuthReceipt,
  canonicalMcpResource,
  compareAndSetMcpToken,
  createMcpTokenBinding,
  getMcpToken,
  removeMcpToken,
  setMcpToken,
  tokenFingerprint,
  type McpOAuthReceipt,
  type McpTokenBinding,
  type McpTokenRecord
} from "./mcp-token-store.js";
import { ownField } from "../own-fields.js";

/**
 * W3-01 — the MCP OAuth 2.1 flow (protocol concern): `omega mcp login`/`logout`, token refresh, and
 * the mid-session 401 → `needs_reauth` classification the bridge consumes. Persistence (the 0600 token
 * store + audit receipts) lives in `mcp-token-store.ts`; this module orchestrates the handshake and
 * writes a receipt on every grant/refresh/revoke.
 *
 * MCP OAuth is a DISTINCT surface from model-subscription OAuth (`connect/oauth-flow.ts`, which
 * impersonates a first-party CLI): MCP servers speak plain OAuth 2.1 + PKCE against their own
 * authorization server. So this owns its own loopback handshake (Authorization Code + PKCE/S256,
 * RFC 8252) while REUSING the audited PKCE primitive (`generatePkce`) and the timing-safe state check
 * (`safeStateEqual`). Everything external is injectable (`fetch`, `openBrowser`, `readPaste`, `now`,
 * `driveCallback`) so the whole flow runs offline in tests with no real browser and no network.
 */

/** One MCP server's OAuth provider — resolved from its config entry (see resolveMcpOAuthProvider). */
export interface McpOAuthProvider {
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  /** MCP resource indicator (RFC 8707) — the server's canonical URL, when known. */
  readonly resource?: string;
  /** A pinned exact loopback redirect; otherwise an OS-assigned port + `/callback` (RFC 8252). */
  readonly redirectUri?: string;
}

/** The `oauth` block a server config entry may carry (all fields optional but the four core ones are needed to login). */
export interface McpServerOAuthConfig {
  readonly authorizeUrl?: string;
  readonly tokenUrl?: string;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly resource?: string;
  readonly redirectUri?: string;
}

/** The slice of a server entry this module needs to resolve a provider. */
export interface McpOAuthServerEntry {
  readonly name: string;
  readonly url?: string;
  readonly oauth?: McpServerOAuthConfig;
}

export class McpOAuthError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "McpOAuthError";
  }
}

/**
 * Resolve a login-ready provider from a server entry. v1 reads an explicit `oauth` block on the entry
 * (configured via `omega mcp add --oauth-*`); the four core fields must be present. Returns a reason
 * string when it cannot, so the CLI prints the exact fix. (Discovery via the server's
 * `.well-known/oauth-authorization-server` is a documented follow-up.)
 */
export function resolveMcpOAuthProvider(
  entry: McpOAuthServerEntry
): { readonly ok: true; readonly provider: McpOAuthProvider } | { readonly ok: false; readonly reason: string } {
  const cfg = entry.oauth;
  if (cfg?.authorizeUrl === undefined || cfg.tokenUrl === undefined || cfg.clientId === undefined) {
    return {
      ok: false,
      reason:
        `server "${entry.name}" has no OAuth configuration. Add one:\n` +
        `  omega mcp add ${entry.name} --url <https://…> --oauth-authorize <URL> --oauth-token <URL> --oauth-client-id <ID> [--oauth-scope <s>]`
    };
  }
  return {
    ok: true,
    provider: {
      authorizeUrl: cfg.authorizeUrl,
      tokenUrl: cfg.tokenUrl,
      clientId: cfg.clientId,
      scopes: cfg.scopes ?? [],
      ...(cfg.resource !== undefined ? { resource: cfg.resource } : entry.url !== undefined ? { resource: entry.url } : {}),
      ...(cfg.redirectUri !== undefined ? { redirectUri: cfg.redirectUri } : {})
    }
  };
}

/** Bind the actual transport resource, never an unrelated oauth.resource override. */
export function resolveMcpServerBinding(entry: McpOAuthServerEntry): McpTokenBinding | undefined {
  const cfg = entry.oauth;
  if (cfg === undefined || cfg === null || typeof cfg !== "object") return undefined;
  // The transport URL the entry itself holds; one only Object.prototype holds never becomes the bound resource.
  const resource = canonicalMcpResource(ownField(entry, "url"));
  if (resource === undefined || (cfg.resource !== undefined && canonicalMcpResource(cfg.resource) !== resource)) return undefined;
  return createMcpTokenBinding(resource, cfg.authorizeUrl, cfg.tokenUrl, cfg.clientId);
}

/** Build the authorize URL with PKCE + redirect params (+ MCP `resource` indicator when known). */
export function buildMcpAuthorizeUrl(
  provider: McpOAuthProvider,
  redirectUri: string,
  challenge: string,
  state: string
): string {
  const url = new URL(provider.authorizeUrl);
  url.searchParams.set("client_id", provider.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  if (provider.scopes.length > 0) {
    url.searchParams.set("scope", provider.scopes.join(" "));
  }
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (provider.resource !== undefined) {
    url.searchParams.set("resource", provider.resource);
  }
  return url.toString();
}

interface TokenResponse {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly scopes?: readonly string[];
}

async function safeText(response: Response, secretValues: readonly string[]): Promise<string> {
  // The request's own secret values, then secret shapes, are screened out before the cut (connect/token-error-body.ts);
  // a body that cannot be read gives a constant text.
  // Known values come from this request only (no stored or environment values are read here).
  return await screenedTokenErrorText(
    response, secretValues, 300);
}

function tokenResponseFrom(json: Record<string, unknown>, now: () => number): TokenResponse {
  const accessToken = typeof json.access_token === "string" ? json.access_token : undefined;
  if (accessToken === undefined) {
    throw new McpOAuthError("token response had no access_token.");
  }
  const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : undefined;
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : undefined;
  const scope = typeof json.scope === "string" ? json.scope.split(/\s+/).filter(Boolean) : undefined;
  return {
    accessToken,
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(expiresIn !== undefined ? { expiresAt: now() + expiresIn * 1000 } : {}),
    ...(scope !== undefined ? { scopes: scope } : {})
  };
}

async function exchangeCode(opts: {
  readonly provider: McpOAuthProvider;
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
}): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: opts.code,
    client_id: opts.provider.clientId,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.verifier,
    ...(opts.provider.resource !== undefined ? { resource: opts.provider.resource } : {})
  });
  const response = await opts.fetch(opts.provider.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString()
  });
  if (!response.ok) {
    throw new McpOAuthError(`token exchange failed: ${response.status} ${await safeText(response, [opts.code, opts.verifier])}`, response.status);
  }
  return tokenResponseFrom((await tokenResponseJson(response, () => new McpOAuthError("token exchange returned a response that is not JSON.", response.status))) as Record<string, unknown>, opts.now);
}

/** Start a one-shot loopback server bound to 127.0.0.1 (RFC 8252). */
async function startLoopback(host: string, port: number): Promise<{ server: Server; port: number }> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(port, host, () => {
      const address = server.address() as AddressInfo | null;
      if (address === null) {
        reject(new McpOAuthError("could not bind loopback server"));
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

/** Resolve when the browser hits the callback path; reject on timeout. */
function waitForCallback(server: Server, timeoutMs: number, callbackPath: string): Promise<{ code: string; state: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new McpOAuthError(`timed out waiting for the browser callback after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== callbackPath) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body><h3>MCP server authorized.</h3><p>You can close this tab and return to your terminal.</p></body></html>");
      clearTimeout(timer);
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      if (!code) {
        reject(new McpOAuthError("callback had no authorization code."));
        return;
      }
      resolve({ code, state });
    });
  });
}

export interface McpLoginOptions {
  readonly server: string;
  readonly provider: McpOAuthProvider;
  /** headless/no-browser: print the URL and read the pasted redirect URL or code instead of a loopback. */
  readonly paste?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly openBrowser?: (url: string) => void | Promise<void>;
  readonly log?: (line: string) => void;
  readonly host?: string;
  readonly timeoutMs?: number;
  /** Paste-mode: read the redirect URL (or bare code) the user pasted back. */
  readonly readPaste?: (prompt: string) => Promise<string>;
  /** Loopback test seam: drive the callback directly instead of opening a real browser. */
  readonly driveCallback?: (authorizeUrl: string, redirectUri: string) => { code?: string; state?: string };
}

export interface McpLoginResult {
  readonly server: string;
  readonly record: McpTokenRecord;
  readonly receipt: McpOAuthReceipt;
  readonly scopes: readonly string[];
}

/**
 * Run the OAuth login for a server, persist the token (0600), and write a `grant` receipt.
 * Default path: loopback (Authorization Code + PKCE). `paste: true` (headless) prints the authorize
 * URL and reads back the pasted redirect URL/code — the fallback for boxes with no reachable browser.
 */
export async function loginMcpServer(options: McpLoginOptions): Promise<McpLoginResult> {
  // Bind to the provider used for this exchange, not a caller mutation during an await.
  options = { ...options, provider: { ...options.provider, scopes: [...options.provider.scopes] } };
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? (() => undefined);
  const host = options.host ?? "127.0.0.1";
  const pkce = generatePkce();

  const token = options.paste === true
    ? await runPasteLogin({ ...options, env, fetch: fetchImpl, now, log, host, pkce })
    : await runLoopbackLogin({ ...options, env, fetch: fetchImpl, now, log, host, pkce });

  const binding = createMcpTokenBinding(
    options.provider.resource, options.provider.authorizeUrl, options.provider.tokenUrl, options.provider.clientId
  );
  const record: McpTokenRecord = {
    server: options.server,
    ...(binding !== undefined ? { binding } : {}),
    accessToken: new RedactedSecret(token.accessToken, `mcp-oauth:${options.server}`),
    ...(token.refreshToken !== undefined
      ? { refreshToken: new RedactedSecret(token.refreshToken, `mcp-oauth-refresh:${options.server}`) }
      : {}),
    ...(token.expiresAt !== undefined ? { expiresAt: token.expiresAt } : {}),
    ...(token.scopes !== undefined ? { scopes: token.scopes } : options.provider.scopes.length > 0 ? { scopes: options.provider.scopes } : {}),
    tokenUrl: options.provider.tokenUrl,
    clientId: options.provider.clientId,
    updatedAt: new Date(now()).toISOString(),
    source: "login"
  };
  const saved = setMcpToken(record, env);
  const receipt = appendMcpOAuthReceipt({
    event: "grant",
    server: options.server,
    ...(record.scopes !== undefined ? { scopes: record.scopes } : {}),
    tokenFingerprint: tokenFingerprint(token.accessToken),
    now: () => new Date(now()),
    env
  });
  return { server: options.server, record: saved, receipt, scopes: record.scopes ?? [] };
}

interface RunLoginInternal extends McpLoginOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly host: string;
  readonly pkce: { readonly verifier: string; readonly challenge: string; readonly state: string };
}

async function runLoopbackLogin(o: RunLoginInternal): Promise<TokenResponse> {
  const fixed = o.provider.redirectUri !== undefined ? new URL(o.provider.redirectUri) : undefined;
  const bindPort = fixed !== undefined ? Number(fixed.port) : 0;
  const callbackPath = fixed?.pathname ?? "/callback";
  const { server, port } = await startLoopback(o.host, bindPort);
  const redirectUri = fixed?.toString() ?? `http://${o.host}:${port}/callback`;
  const authorizeUrl = buildMcpAuthorizeUrl(o.provider, redirectUri, o.pkce.challenge, o.pkce.state);
  try {
    o.log(`Opening your browser to authorize "${o.server}". If it doesn't open, paste this URL:\n  ${authorizeUrl}\n`);
    await o.openBrowser?.(authorizeUrl);
    const { code, state } = o.driveCallback
      ? o.driveCallback(authorizeUrl, redirectUri)
      : await waitForCallback(server, o.timeoutMs ?? 300_000, callbackPath);
    if (!code) {
      throw new McpOAuthError("authorization was not completed (no code).");
    }
    if (!state || !safeStateEqual(state, o.pkce.state)) {
      throw new McpOAuthError("state mismatch — possible CSRF; aborting.");
    }
    return await exchangeCode({ provider: o.provider, code, verifier: o.pkce.verifier, redirectUri, fetch: o.fetch, now: o.now });
  } finally {
    server.close();
  }
}

async function runPasteLogin(o: RunLoginInternal): Promise<TokenResponse> {
  const redirectUri = o.provider.redirectUri ?? "urn:ietf:wg:oauth:2.0:oob";
  const authorizeUrl = buildMcpAuthorizeUrl(o.provider, redirectUri, o.pkce.challenge, o.pkce.state);
  o.log(`Open this URL in any browser to authorize "${o.server}", then paste the code (or the full redirect URL) back:\n  ${authorizeUrl}\n`);
  if (o.readPaste === undefined) {
    throw new McpOAuthError("paste-mode login needs a reader for the pasted code (no interactive input available).");
  }
  const pasted = (await o.readPaste("Paste the authorization code or redirect URL: ")).trim();
  const { code, state } = extractCodeFromPaste(pasted);
  if (!code) {
    throw new McpOAuthError("no authorization code found in the pasted value.");
  }
  // A bare pasted code carries no state to check; only enforce state when a full redirect URL was pasted.
  if (state !== undefined && !safeStateEqual(state, o.pkce.state)) {
    throw new McpOAuthError("state mismatch — possible CSRF; aborting.");
  }
  return await exchangeCode({ provider: o.provider, code, verifier: o.pkce.verifier, redirectUri, fetch: o.fetch, now: o.now });
}

/** Pull `code` (+ optional `state`) from either a full redirect URL or a bare code the user pasted. */
export function extractCodeFromPaste(pasted: string): { code?: string; state?: string } {
  const value = pasted.trim();
  if (value.length === 0) {
    return {};
  }
  if (value.includes("://") || value.startsWith("?") || value.includes("code=")) {
    try {
      const url = value.startsWith("?") ? new URL(`http://x${value}`) : new URL(value);
      const code = url.searchParams.get("code") ?? undefined;
      const state = url.searchParams.get("state") ?? undefined;
      return { ...(code !== undefined ? { code } : {}), ...(state !== undefined ? { state } : {}) };
    } catch {
      return {};
    }
  }
  return { code: value };
}

/** Internal control result: deliberately no new user-facing error text. */
export class McpRefreshSupersededError extends McpOAuthError {
  readonly code = "MCP_REFRESH_SUPERSEDED";
  constructor() { super(""); }
}

export interface McpRefreshResult {
  readonly server: string;
  readonly record: McpTokenRecord;
  readonly receipt: McpOAuthReceipt;
}

/**
 * Refresh a server's access token using its stored refresh token (no config needed — `tokenUrl` +
 * `clientId` were captured at login). Persists the rotated token and writes a `refresh` receipt.
 * Throws {@link McpOAuthError} when there is no stored refresh token or the grant is rejected.
 * `signal` cancels the token request, which also gives up after `timeoutMs` (default 30 s).
 */
export async function refreshMcpServerToken(options: {
  readonly server: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<McpRefreshResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const existing = getMcpToken(options.server, env);
  if (existing === undefined || existing.refreshToken === undefined) {
    throw new McpOAuthError(`no refresh token stored for "${options.server}" — run: omega mcp login ${options.server}`);
  }
  // The decoder validates canonical bindings and positive safe-integer generations.
  // Reject legacy/partial or internally inconsistent identity before revealing a refresh token.
  // The record's own binding only: a legacy record holds none, whatever Object.prototype holds.
  const binding = ownField(existing, "binding");
  if (existing.generation === undefined || binding === undefined ||
      existing.clientId !== binding.clientId ||
      canonicalMcpResource(existing.tokenUrl) !== binding.tokenUrl) {
    throw new McpOAuthError("Unauthorized", 401);
  }
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: existing.refreshToken.reveal(),
    client_id: existing.clientId,
    resource: binding.resource
  });
  const deadline = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const response = await fetchImpl(existing.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
    signal: options.signal !== undefined ? AbortSignal.any([options.signal, deadline]) : deadline
  });
  if (!response.ok) {
    // invalid_grant ⇒ the session is dead; the caller must re-login (never a silent stale retry).
    throw new McpOAuthError(`token refresh failed: ${response.status} ${await safeText(response, [body.get("refresh_token") ?? ""])}`, response.status);
  }
  const token = tokenResponseFrom((await tokenResponseJson(response, () => new McpOAuthError("token refresh returned a response that is not JSON.", response.status))) as Record<string, unknown>, now);
  const record: McpTokenRecord = {
    server: options.server,
    binding,
    accessToken: new RedactedSecret(token.accessToken, `mcp-oauth:${options.server}`),
    // Rotating refresh tokens are honored; a non-rotating provider keeps the prior refresh token.
    refreshToken: token.refreshToken !== undefined
      ? new RedactedSecret(token.refreshToken, `mcp-oauth-refresh:${options.server}`)
      : existing.refreshToken,
    ...(token.expiresAt !== undefined ? { expiresAt: token.expiresAt } : {}),
    ...(token.scopes !== undefined ? { scopes: token.scopes } : existing.scopes !== undefined ? { scopes: existing.scopes } : {}),
    tokenUrl: existing.tokenUrl,
    clientId: existing.clientId,
    updatedAt: new Date(now()).toISOString(),
    source: "refresh"
  };
  const saved = compareAndSetMcpToken(record, existing, env);
  if (!saved.ok) throw new McpRefreshSupersededError();
  const receipt = appendMcpOAuthReceipt({
    event: "refresh",
    server: options.server,
    ...(record.scopes !== undefined ? { scopes: record.scopes } : {}),
    tokenFingerprint: tokenFingerprint(token.accessToken),
    now: () => new Date(now()),
    env
  });
  return { server: options.server, record: saved.record, receipt };
}

export interface McpLogoutResult {
  readonly server: string;
  readonly removed: boolean;
  readonly receipt?: McpOAuthReceipt;
}

/** Revoke a server's stored token (delete it) and write a `revoke` receipt when one existed. */
export function logoutMcpServer(server: string, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()): McpLogoutResult {
  const removed = removeMcpToken(server, env);
  if (!removed) {
    return { server, removed: false };
  }
  const receipt = appendMcpOAuthReceipt({ event: "revoke", server, now, env });
  return { server, removed: true, receipt };
}

/** The success receipt line for `omega mcp login` — every claim is mechanically true. */
export function mcpLoginReceiptLine(result: McpLoginResult): string {
  const scopes = result.scopes.length > 0 ? ` (scopes: ${result.scopes.join(", ")})` : "";
  return (
    `✓ logged in to MCP "${result.server}"${scopes} — token stored 0600, grant receipt ${result.receipt.entryId}. ` +
    `It loads on the next 'omega chat', or run /mcp reconnect ${result.server} now.`
  );
}

/** The receipt line for `omega mcp logout` (revoked, or nothing-to-revoke). */
export function mcpLogoutReceiptLine(result: McpLogoutResult): string {
  return result.removed && result.receipt !== undefined
    ? `✓ logged out of MCP "${result.server}" — token removed, revoke receipt ${result.receipt.entryId}.`
    : `No stored login for MCP "${result.server}" — nothing to revoke.`;
}

// ---------------------------------------------------------------------------
// Mid-session 401 → needs_reauth (consumed by mcp-bridge.ts)
// ---------------------------------------------------------------------------

/**
 * True when a bridged-tool error is an authentication failure that a re-login fixes (401, or an
 * explicit OAuth token-invalid signal). Deliberately NARROW — a 403 (permission/scope denial the
 * user cannot fix by re-auth) is NOT treated as needs-reauth, to avoid a re-login prompt loop.
 */
export function classifyMcpReauth(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (/\b401\b/.test(message) || message.includes("unauthorized")) {
    return true;
  }
  return (
    message.includes("invalid_token") ||
    message.includes("invalid token") ||
    message.includes("token expired") ||
    message.includes("token_expired") ||
    message.includes("invalid_grant") ||
    message.includes("www-authenticate")
  );
}

/** The structured tool result a bridged tool returns on a 401 — the model reads it and stops retrying. */
export function buildMcpNeedsReauthResult(server: string, detail?: string): {
  readonly status: "needs_reauth";
  readonly server: string;
  readonly message: string;
  readonly action: string;
  readonly retryable: false;
  readonly detail?: string;
} {
  return {
    status: "needs_reauth",
    server,
    message: `MCP server "${server}" rejected the request — its authorization expired or was revoked. Do NOT retry; the operator must re-authenticate.`,
    action: `omega mcp login ${server}`,
    retryable: false,
    ...(detail !== undefined && detail.length > 0 ? { detail: detail.slice(0, 200) } : {})
  };
}

/** The one-line HUD note surfaced when a bridged tool hits a 401 mid-session. */
export function formatMcpReauthNote(server: string): string {
  return `⚠ MCP ${server} needs re-auth — run: omega mcp login ${server} (then /mcp reconnect ${server})`;
}

// Token endpoint error bodies are screened before the cut. Imported last (hoisted) so the lines above keep their numbers.
import { screenedTokenErrorText, tokenResponseJson } from "../connect/token-error-body.js";

export interface McpOAuthDiscoveryOptions {
  readonly fetch?: typeof fetch;
  readonly redirectUri?: string;
  readonly clientName?: string;
  readonly clientMetadataUrl?: string;
  readonly timeoutMs?: number;
}

export interface McpOAuthDiscoveredMeta {
  readonly authorizationServer: string;
  readonly registrationMethod: "manual" | "dcr" | "client-id-metadata";
  readonly resourceMetadataUrl?: string;
}

export type McpOAuthDiscoveryResult =
  | { readonly ok: true; readonly provider: McpOAuthProvider; readonly discovered: McpOAuthDiscoveredMeta }
  | { readonly ok: false; readonly reason: string };

const DEFAULT_CLIENT_METADATA_URL = "https://omega.futureagi.com/oauth/client-metadata.json";

const MAX_OAUTH_DISCOVERY_BYTES = 256 * 1024;

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
}

function isLoopbackHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(h);
}

function isPrivateOrReservedHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (!h || isLoopbackHost(h)) return true;
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (h.includes(":")) {
    if (h === "::" || h.startsWith("fc") || h.startsWith("fd") || /^fe[89ab][0-9a-f]:/.test(h) || h.startsWith("ff")) return true;
    if (h.startsWith("64:ff9b:") || h.startsWith("2002:") || h.startsWith("::ffff:")) return true;
  }
  return false;
}

function isAllowedOAuthEndpoint(raw: unknown, allowLoopback = false): raw is string {
  if (typeof raw !== "string" || raw.trim() === "") return false;
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname;
    if (parsed.protocol === "http:") {
      return allowLoopback && isLoopbackHost(host);
    }
    if (parsed.protocol === "https:") {
      if (isLoopbackHost(host)) return allowLoopback;
      return !isPrivateOrReservedHost(host);
    }
    return false;
  } catch {
    return false;
  }
}

function parseResourceMetadataFromHeader(header: string | null, allowLoopback = false): string | undefined {
  if (!header) return undefined;
  const match = /resource_metadata\s*=\s*"([^"]+)"/i.exec(header) ?? /resource_metadata\s*=\s*([^\s,]+)/i.exec(header);
  const candidate = match?.[1]?.trim();
  return candidate && isAllowedOAuthEndpoint(candidate, allowLoopback) ? candidate : undefined;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string | undefined> {
  const cl = res.headers?.get?.("content-length");
  if (cl !== null && cl !== undefined && Number(cl) > maxBytes) return undefined;
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return undefined;
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
  }
  const text = await res.text();
  return Buffer.byteLength(text, "utf8") <= maxBytes ? text : undefined;
}

async function fetchJsonRecord(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Record<string, unknown> | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, redirect: "error", signal: controller.signal });
    if (!res.ok) return undefined;
    const text = await readBoundedText(res, MAX_OAUTH_DISCOVERY_BYTES);
    if (text === undefined) return undefined;
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Reserve an available loopback port on 127.0.0.1 so RFC 7591 DCR can register the exact callback URI. */
export async function reserveLoopbackCallbackUri(host = "127.0.0.1", callbackPath = "/callback"): Promise<string> {
  const { server, port } = await startLoopback(host, 0);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://${host}:${port}${callbackPath}`;
}

/**
 * Discover OAuth 2.1 configuration for a URL-only remote MCP server using the MCP Authorization
 * specification: HTTP 401 WWW-Authenticate / RFC 9728 Protected Resource Metadata -> RFC 8414
 * Authorization Server Metadata (with OIDC fallback) -> RFC 7591 Dynamic Client Registration (or
 * Client ID Metadata Document). Any manually configured `entry.oauth` fields override discovery.
 */
export async function discoverMcpOAuthProvider(
  entry: McpOAuthServerEntry,
  options: McpOAuthDiscoveryOptions = {}
): Promise<McpOAuthDiscoveryResult> {
  const manual = entry.oauth;
  const baseUrl = ownField(entry, "url");
  if (!isAllowedOAuthEndpoint(baseUrl, true)) {
    return {
      ok: false,
      reason: `server "${entry.name}" needs a valid https:// MCP URL (or manual --oauth-* flags) for OAuth discovery.`
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const serverUrl = new URL(baseUrl);
  const allowLoopbackDiscovery = isLoopbackHost(serverUrl.hostname);

  // 1. Probe MCP endpoint for 401 WWW-Authenticate resource_metadata hint.
  let headerMetaUrl: string | undefined;
  try {
    const probeController = new AbortController();
    const probeTimer = setTimeout(() => probeController.abort(), timeoutMs);
    try {
      const probeRes = await fetchImpl(baseUrl, {
        method: "GET",
        headers: { accept: "application/json, text/event-stream" },
        redirect: "error",
        signal: probeController.signal
      });
      if (probeRes.status === 401) {
        headerMetaUrl = parseResourceMetadataFromHeader(probeRes.headers.get("www-authenticate"), allowLoopbackDiscovery);
      }
    } finally {
      clearTimeout(probeTimer);
    }
  } catch {
    // Best-effort probe; continue with well-known RFC 9728 discovery.
  }

  // 2. RFC 9728 Protected Resource Metadata.
  const prmCandidates: string[] = [];
  if (headerMetaUrl !== undefined) prmCandidates.push(headerMetaUrl);
  const pathSuffix = serverUrl.pathname && serverUrl.pathname !== "/" ? serverUrl.pathname.replace(/\/+$/, "") : "";
  if (pathSuffix) prmCandidates.push(`${serverUrl.origin}/.well-known/oauth-protected-resource${pathSuffix}`);
  prmCandidates.push(`${serverUrl.origin}/.well-known/oauth-protected-resource`);

  let resourceMetadataUrl: string | undefined;
  let prmDoc: Record<string, unknown> | undefined;
  for (const candidate of prmCandidates) {
    const doc = await fetchJsonRecord(fetchImpl, candidate, { method: "GET", headers: { accept: "application/json" } }, timeoutMs);
    if (doc !== undefined) {
      prmDoc = doc;
      resourceMetadataUrl = candidate;
      break;
    }
  }

  let authServerOrigin = serverUrl.origin;
  let authServerPath = "";
  const rawAuthServers = prmDoc !== undefined ? ownField(prmDoc, "authorization_servers") : undefined;
  if (Array.isArray(rawAuthServers)) {
    const firstValid = rawAuthServers.find((candidate): candidate is string => isAllowedOAuthEndpoint(candidate, allowLoopbackDiscovery));
    if (firstValid !== undefined) {
      const parsedAs = new URL(firstValid);
      authServerOrigin = parsedAs.origin;
      authServerPath = parsedAs.pathname && parsedAs.pathname !== "/" ? parsedAs.pathname.replace(/\/+$/, "") : "";
    }
  }
  const authorizationServer = `${authServerOrigin}${authServerPath}`;

  // 3. RFC 8414 Authorization Server Metadata (with OIDC fallback).
  const asmCandidates: string[] = [];
  if (authServerPath) {
    asmCandidates.push(`${authServerOrigin}/.well-known/oauth-authorization-server${authServerPath}`);
    asmCandidates.push(`${authServerOrigin}${authServerPath}/.well-known/openid-configuration`);
  }
  asmCandidates.push(`${authServerOrigin}/.well-known/oauth-authorization-server`);
  asmCandidates.push(`${authServerOrigin}/.well-known/openid-configuration`);

  let asmDoc: Record<string, unknown> | undefined;
  for (const candidate of asmCandidates) {
    const doc = await fetchJsonRecord(fetchImpl, candidate, { method: "GET", headers: { accept: "application/json" } }, timeoutMs);
    if (doc !== undefined && isAllowedOAuthEndpoint(ownField(doc, "authorization_endpoint"), allowLoopbackDiscovery) && isAllowedOAuthEndpoint(ownField(doc, "token_endpoint"), allowLoopbackDiscovery)) {
      asmDoc = doc;
      break;
    }
  }

  const discoveredAuthUrl = asmDoc !== undefined ? ownField(asmDoc, "authorization_endpoint") : undefined;
  const discoveredTokenUrl = asmDoc !== undefined ? ownField(asmDoc, "token_endpoint") : undefined;
  const authorizeUrl = manual?.authorizeUrl ?? (isAllowedOAuthEndpoint(discoveredAuthUrl, allowLoopbackDiscovery) ? discoveredAuthUrl : undefined);
  const tokenUrl = manual?.tokenUrl ?? (isAllowedOAuthEndpoint(discoveredTokenUrl, allowLoopbackDiscovery) ? discoveredTokenUrl : undefined);

  if (authorizeUrl === undefined || tokenUrl === undefined) {
    return {
      ok: false,
      reason:
        `server "${entry.name}" has no OAuth configuration and automatic discovery could not find OAuth endpoints (${baseUrl}). Supply them manually:\n` +
        `  omega mcp add ${entry.name} --url ${baseUrl} --oauth-authorize <URL> --oauth-token <URL> --oauth-client-id <ID> [--oauth-scope <s>]`
    };
  }

  // Scopes: manual override > protected resource scopes_supported > authorization server scopes_supported.
  let scopes: readonly string[] = manual?.scopes ?? [];
  if (scopes.length === 0) {
    const prmScopes = prmDoc !== undefined ? ownField(prmDoc, "scopes_supported") : undefined;
    const asmScopes = asmDoc !== undefined ? ownField(asmDoc, "scopes_supported") : undefined;
    const picked = Array.isArray(prmScopes) ? prmScopes : Array.isArray(asmScopes) ? asmScopes : [];
    scopes = picked.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  }

  const discoveredResource = prmDoc !== undefined ? ownField(prmDoc, "resource") : undefined;
  const resource = manual?.resource ?? (isAllowedOAuthEndpoint(discoveredResource, allowLoopbackDiscovery) ? discoveredResource : baseUrl);
  const redirectUri = manual?.redirectUri ?? options.redirectUri;

  // 4. Client ID: manual override > RFC 7591 Dynamic Client Registration > Client ID Metadata Document.
  let clientId = manual?.clientId;
  let registrationMethod: "manual" | "dcr" | "client-id-metadata" = "manual";

  if (clientId === undefined) {
    const regEndpoint = asmDoc !== undefined ? ownField(asmDoc, "registration_endpoint") : undefined;
    const supportsMetadataDoc = asmDoc !== undefined && ownField(asmDoc, "client_id_metadata_document_supported") === true;
    if (isAllowedOAuthEndpoint(regEndpoint, allowLoopbackDiscovery)) {
      const regRedirect = redirectUri ?? "http://127.0.0.1/callback";
      const regDoc = await fetchJsonRecord(
        fetchImpl,
        regEndpoint,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            client_name: options.clientName ?? "Omega CLI",
            redirect_uris: [regRedirect],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none"
          })
        },
        timeoutMs
      );
      const registeredId = regDoc !== undefined ? ownField(regDoc, "client_id") : undefined;
      if (typeof registeredId === "string" && registeredId.trim() !== "") {
        clientId = registeredId.trim();
        registrationMethod = "dcr";
      }
    }
    if (clientId === undefined && supportsMetadataDoc) {
      clientId = options.clientMetadataUrl ?? DEFAULT_CLIENT_METADATA_URL;
      registrationMethod = "client-id-metadata";
    }
  }

  if (clientId === undefined) {
    return {
      ok: false,
      reason:
        `discovered OAuth endpoints for "${entry.name}" (${authorizationServer}), but dynamic client registration was unavailable. Provide a client id:\n` +
        `  omega mcp add ${entry.name} --url ${baseUrl} --oauth-authorize ${authorizeUrl} --oauth-token ${tokenUrl} --oauth-client-id <ID>`
    };
  }

  return {
    ok: true,
    provider: {
      authorizeUrl,
      tokenUrl,
      clientId,
      scopes,
      resource,
      ...(redirectUri !== undefined ? { redirectUri } : {})
    },
    discovered: {
      authorizationServer,
      registrationMethod,
      ...(resourceMetadataUrl !== undefined ? { resourceMetadataUrl } : {})
    }
  };
}
