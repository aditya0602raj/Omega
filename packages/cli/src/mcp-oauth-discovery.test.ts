import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mcpCommand } from "./mcp-command.js";
import { discoverMcpOAuthProvider } from "./chat/mcp-oauth.js";

const dirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "omega-mcp-oauth-disc-"));
  dirs.push(dir);
  return dir;
}

async function startMockMcpOAuthServer(mode: "well-known" | "www-authenticate"): Promise<{
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
  readonly calls: string[];
}> {
  const calls: string[] = [];
  let baseUrl = "";
  const srv = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    calls.push(`${req.method} ${reqUrl.pathname}`);

    if (reqUrl.pathname === "/mcp") {
      if (mode === "www-authenticate") {
        res.statusCode = 401;
        res.setHeader("www-authenticate", `Bearer resource_metadata="${baseUrl}/custom/prm.json"`);
        res.end();
        return;
      }
      res.statusCode = 401;
      res.end();
      return;
    }

    if (
      (mode === "www-authenticate" && reqUrl.pathname === "/custom/prm.json") ||
      (mode === "well-known" && reqUrl.pathname === "/.well-known/oauth-protected-resource/mcp")
    ) {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          scopes_supported: ["mcp:read", "mcp:tools"],
        }),
      );
      return;
    }

    if (reqUrl.pathname === "/.well-known/oauth-authorization-server") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          registration_endpoint: `${baseUrl}/oauth/register`,
          scopes_supported: ["mcp:read"],
        }),
      );
      return;
    }

    if (reqUrl.pathname === "/oauth/register" && req.method === "POST") {
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ client_id: "dcr-client-42" }));
      return;
    }

    if (reqUrl.pathname === "/oauth/token" && req.method === "POST") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "mcp-access-token-12345",
          refresh_token: "mcp-refresh-token-67890",
          expires_in: 3600,
          scope: "mcp:read mcp:tools",
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end();
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    calls,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("MCP OAuth .well-known discovery and Universal MCP CLI snippets", () => {
  it("completes omega mcp add + omega mcp login with zero --oauth-* flags via RFC 9728 + RFC 8414 + RFC 7591", async () => {
    const home = makeTempDir();
    const env = { ...process.env, HOME: home, OMEGA_HOME: path.join(home, ".omega") };
    const mock = await startMockMcpOAuthServer("well-known");

    let out = "";
    const addCode = await mcpCommand(["add", "future-agi-mcp", "--url", `${mock.baseUrl}/mcp`], {
      cwd: home,
      env,
      stdout: (s) => {
        out += s;
      },
    });
    expect(addCode).toBe(0);

    out = "";
    const loginCode = await mcpCommand(["login", "future-agi-mcp", "--json"], {
      cwd: home,
      env,
      stdout: (s) => {
        out += s;
      },
      openBrowser: () => {},
      driveOAuthCallback: (authorizeUrl) => {
        const parsed = new URL(authorizeUrl);
        expect(parsed.origin + parsed.pathname).toBe(`${mock.baseUrl}/oauth/authorize`);
        expect(parsed.searchParams.get("client_id")).toBe("dcr-client-42");
        expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
        return { code: "auth-code-99", state: parsed.searchParams.get("state")! };
      },
    });
    expect(loginCode).toBe(0);
    const parsedOut = JSON.parse(out.trim()) as {
      protocol: string;
      server: string;
      scopes: string[];
    };
    expect(parsedOut.protocol).toBe("omega-mcp-login/v1");
    expect(parsedOut.server).toBe("future-agi-mcp");
    expect(parsedOut.scopes).toEqual(["mcp:read", "mcp:tools"]);
    expect(mock.calls).toContain("GET /.well-known/oauth-protected-resource/mcp");
    expect(mock.calls).toContain("GET /.well-known/oauth-authorization-server");
    expect(mock.calls).toContain("POST /oauth/register");
    expect(mock.calls).toContain("POST /oauth/token");
  });

  it("supports direct omega mcp login --url <url> with WWW-Authenticate resource_metadata discovery", async () => {
    const home = makeTempDir();
    const env = { ...process.env, HOME: home, OMEGA_HOME: path.join(home, ".omega") };
    const mock = await startMockMcpOAuthServer("www-authenticate");

    const disc = await discoverMcpOAuthProvider({ name: "gw", url: `${mock.baseUrl}/mcp` });
    expect(disc.ok).toBe(true);
    if (disc.ok) {
      expect(disc.provider.clientId).toBe("dcr-client-42");
      expect(disc.provider.authorizeUrl).toBe(`${mock.baseUrl}/oauth/authorize`);
      expect(disc.provider.tokenUrl).toBe(`${mock.baseUrl}/oauth/token`);
    }

    let out = "";
    const loginCode = await mcpCommand(["login", "--url", `${mock.baseUrl}/mcp`, "--json"], {
      cwd: home,
      env,
      stdout: (s) => {
        out += s;
      },
      openBrowser: () => {},
      driveOAuthCallback: (authorizeUrl) => {
        const parsed = new URL(authorizeUrl);
        return { code: "auth-code-www", state: parsed.searchParams.get("state")! };
      },
    });
    expect(loginCode).toBe(0);
    expect(JSON.parse(out.trim()).server).toBe("future-agi-mcp");
  });

  it("accepts every Universal MCP dialog CLI snippet (API key + OAuth) without unknown command or flag exit 2", async () => {
    const home = makeTempDir();
    const env = {
      ...process.env,
      HOME: home,
      OMEGA_HOME: path.join(home, ".omega"),
      AGENTCC_API_KEY: "sk-agentcc-test-token-123456",
    };
    const mock = await startMockMcpOAuthServer("well-known");

    // 1. API-key snippet: omega mcp add <name> --url <url> --auth-token-env AGENTCC_API_KEY
    let out1 = "";
    const c1 = await mcpCommand(
      [
        "add",
        "future-agi-mcp",
        "--url",
        `${mock.baseUrl}/mcp`,
        "--auth-token-env",
        "AGENTCC_API_KEY",
      ],
      {
        cwd: home,
        env,
        stdout: (s) => {
          out1 += s;
        },
      },
    );
    expect(c1).toBe(0);

    // 2. Verify registered via omega mcp get
    let out2 = "";
    const c2 = await mcpCommand(["get", "future-agi-mcp", "--json"], {
      cwd: home,
      env,
      stdout: (s) => {
        out2 += s;
      },
    });
    expect(c2).toBe(0);
    expect(JSON.parse(out2).server.url).toBe(`${mock.baseUrl}/mcp`);

    // 3. OAuth snippet: omega mcp add + omega mcp login (zero unknown-flag errors)
    let out3 = "";
    const c3 = await mcpCommand(["login", "future-agi-mcp", "--json"], {
      cwd: home,
      env,
      stdout: (s) => {
        out3 += s;
      },
      openBrowser: () => {},
      driveOAuthCallback: (authorizeUrl) => {
        const parsed = new URL(authorizeUrl);
        return { code: "auth-code-snippet", state: parsed.searchParams.get("state")! };
      },
    });
    expect(c3).toBe(0);
  });
});
