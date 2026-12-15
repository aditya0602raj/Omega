import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverMcpOAuthProvider } from "./mcp-oauth.js";
import { getMcpToken } from "./mcp-token-store.js";
import { mcpCommand, configuredServers } from "../mcp-command.js";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function startMockDiscoveryServer(mode: "dcr" | "client-id-metadata" = "dcr") {
  const registeredRedirects: string[] = [];
  let tokenExchanges = 0;
  let origin = "";
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", origin || "http://127.0.0.1");
    if (url.pathname === "/mcp") {
      res.writeHead(401, {
        "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end("Unauthorized");
      return;
    }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${origin}/mcp`,
          authorization_servers: [`${origin}/auth`],
          scopes_supported: ["read", "write"],
        }),
      );
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server/auth") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: `${origin}/auth`,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          ...(mode === "dcr"
            ? { registration_endpoint: `${origin}/oauth/register` }
            : { client_id_metadata_document_supported: true }),
          scopes_supported: ["read", "write"],
        }),
      );
      return;
    }
    if (url.pathname === "/oauth/register" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          redirect_uris?: string[];
        };
        registeredRedirects.push(...(body.redirect_uris ?? []));
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ client_id: "dcr-client-123" }));
      });
      return;
    }
    if (url.pathname === "/oauth/token" && req.method === "POST") {
      tokenExchanges++;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        if (params.get("code") !== "auth-code-ok" || !params.get("code_verifier")) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "mcp-access-token-xyz",
            refresh_token: "mcp-refresh-token-abc",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "read write",
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${addr.port}`;
  servers.push(server);
  return { origin, registeredRedirects, getTokenExchanges: () => tokenExchanges };
}

describe("URL-only remote MCP OAuth discovery (RFC 9728 / RFC 8414 / RFC 7591)", () => {
  it("runs omega mcp add --url then omega mcp login with zero manual OAuth flags via DCR + PKCE", async () => {
    const mock = await startMockDiscoveryServer("dcr");
    const home = mkdtempSync(path.join(tmpdir(), "omega-mcp-oauth-dcr-"));
    tempDirs.push(home);
    const env = { ...process.env, OMEGA_HOME: home };
    const lines: string[] = [];

    const addCode = await mcpCommand(["add", "linear-demo", "--url", `${mock.origin}/mcp`], {
      env,
      stdout: (s: string) => {
        lines.push(s);
      },
    });
    expect(addCode).toBe(0);

    let capturedAuthorizeUrl = "";
    const loginCode = await mcpCommand(["login", "linear-demo", "--json"], {
      env,
      stdout: (s: string) => {
        lines.push(s);
      },
      openBrowser: () => undefined,
      driveOAuthCallback: (authorizeUrl) => {
        capturedAuthorizeUrl = authorizeUrl;
        const parsed = new URL(authorizeUrl);
        return { code: "auth-code-ok", state: parsed.searchParams.get("state") ?? "" };
      },
    });
    expect(loginCode, lines.join("")).toBe(0);
    expect(capturedAuthorizeUrl).toContain(`${mock.origin}/oauth/authorize`);
    expect(capturedAuthorizeUrl).toContain("code_challenge_method=S256");
    expect(capturedAuthorizeUrl).toContain("client_id=dcr-client-123");
    expect(mock.registeredRedirects.length).toBe(1);
    expect(mock.getTokenExchanges()).toBe(1);

    const saved = getMcpToken("linear-demo", env);
    expect(saved?.accessToken.reveal()).toBe("mcp-access-token-xyz");
    expect(saved?.clientId).toBe("dcr-client-123");

    // Discovered non-secret OAuth endpoints were persisted on the server entry
    const entry = configuredServers("user", { env }).find((s) => s.name === "linear-demo");
    expect(entry?.oauth?.authorizeUrl).toBe(`${mock.origin}/oauth/authorize`);
    expect(entry?.oauth?.tokenUrl).toBe(`${mock.origin}/oauth/token`);
    expect(entry?.oauth?.clientId).toBe("dcr-client-123");
  });

  it("supports Client ID Metadata Document discovery and preserves manual overrides", async () => {
    const mock = await startMockDiscoveryServer("client-id-metadata");
    const discovered = await discoverMcpOAuthProvider({
      name: "meta-demo",
      url: `${mock.origin}/mcp`,
    });
    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;
    expect(discovered.discovered.registrationMethod).toBe("client-id-metadata");
    expect(discovered.provider.clientId).toContain("client-metadata.json");
    expect(discovered.provider.scopes).toEqual(["read", "write"]);

    // Manual flags override discovered values
    const overridden = await discoverMcpOAuthProvider({
      name: "meta-demo",
      url: `${mock.origin}/mcp`,
      oauth: { clientId: "manual-client-id", scopes: ["custom"] },
    });
    expect(overridden.ok).toBe(true);
    if (!overridden.ok) return;
    expect(overridden.discovered.registrationMethod).toBe("manual");
    expect(overridden.provider.clientId).toBe("manual-client-id");
    expect(overridden.provider.scopes).toEqual(["custom"]);
  });
});
