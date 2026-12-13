import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { McpAutoClient, McpHttpClient } from "./mcp.js";

function createStatefulMcpHttpServer() {
  const liveSessions = new Set<string>();
  let nextSessionNum = 0;
  let initializeCount = 0;
  let deleteCount = 0;
  const toolCalls: Array<{ sessionId: string; args: unknown }> = [];

  const server = createServer((req, res) => {
    const sid = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined;
    if (req.method === "DELETE") {
      deleteCount += 1;
      if (sid && liveSessions.delete(sid)) {
        res.writeHead(204).end();
      } else {
        res.writeHead(404).end();
      }
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (body.method === "initialize") {
        initializeCount += 1;
        const created = `sess-${++nextSessionNum}`;
        liveSessions.add(created);
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": created
        });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "test-mcp", version: "1.0.0" }
          }
        }));
        return;
      }
      if (!sid || !liveSessions.has(sid)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "session not found" }));
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (body.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sid });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "add", description: "Add two numbers", inputSchema: { type: "object" } }]
          }
        }));
        return;
      }
      if (body.method === "tools/call") {
        const params = (body.params ?? {}) as { name?: string; arguments?: { a?: number; b?: number } };
        toolCalls.push({ sessionId: sid, args: params.arguments });
        const sum = Number(params.arguments?.a ?? 0) + Number(params.arguments?.b ?? 0);
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sid });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: String(sum) }] }
        }));
        return;
      }
      res.writeHead(400).end();
    });
  });

  return {
    server,
    liveSessions,
    toolCalls,
    get initializeCount() { return initializeCount; },
    get deleteCount() { return deleteCount; },
    dropAllSessions() { liveSessions.clear(); }
  };
}

describe("McpHttpClient pooled socket retry and session recovery", () => {
  it("retries once when a pooled keep-alive socket closes before any response and preserves cause on persistent failure", async () => {
    let calls = 0;
    const flakyFetch: typeof fetch = async (_input, init) => {
      calls += 1;
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      if (parsed.method === "initialize") {
        return new Response(JSON.stringify({
          jsonrpc: "2.0",
          id: parsed.id,
          result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }
        }), { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
      }
      if (parsed.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (parsed.method === "tools/call" && calls === 3) {
        const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
        throw new TypeError("fetch failed", { cause });
      }
      return new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: parsed.id,
        result: { content: [{ type: "text", text: "ok" }] }
      }), { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
    };

    const client = new McpHttpClient({ url: "http://127.0.0.1:9999/mcp", fetch: flakyFetch });
    const result = await client.callTool("add", { a: 2, b: 3 });
    expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(calls).toBe(4); // initialize + initialized + failed socket + retried tools/call

    // Persistent failure preserves cause.code and includes method + server in message
    const failingFetch: typeof fetch = async () => {
      const cause = Object.assign(new Error("connection reset by peer"), { code: "ECONNRESET" });
      throw new TypeError("fetch failed", { cause });
    };
    const failingClient = new McpHttpClient({ url: "http://127.0.0.1:9999/mcp", fetch: failingFetch });
    let caught: unknown;
    try {
      await failingClient.listTools();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error & { cause?: Error & { cause?: { code?: string } } };
    expect(err.message).toContain("initialize");
    expect(err.message).toContain("http://127.0.0.1:9999/mcp");
    expect(err.message).toContain("ECONNRESET");
    expect(err.cause).toBeDefined();
  });

  it("re-initializes and recovers after server drops session (HTTP 404), including concurrent callers", async () => {
    const fixture = createStatefulMcpHttpServer();
    await new Promise<void>((resolve) => fixture.server.listen(0, "127.0.0.1", resolve));
    const port = (fixture.server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/mcp`;
    try {
      const client = new McpHttpClient({ url });
      const first = await client.callTool("add", { a: 1, b: 2 });
      expect(first.content).toEqual([{ type: "text", text: "3" }]);
      expect(fixture.initializeCount).toBe(1);

      // Simulate server restart / session expiry
      fixture.dropAllSessions();

      // 20 concurrent calls after session drop should share one re-initialize and all succeed
      const wave = await Promise.all(
        Array.from({ length: 20 }, (_, i) => client.callTool("add", { a: i, b: 1 }))
      );
      expect(wave.map((r) => (r.content[0] as { text: string }).text)).toEqual(
        Array.from({ length: 20 }, (_, i) => String(i + 1))
      );
      expect(fixture.initializeCount).toBe(2);
      expect(fixture.toolCalls.length).toBe(21);

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["add"]);

      await client.close();
      expect(fixture.deleteCount).toBe(1);
      expect(fixture.liveSessions.size).toBe(0);

      // Calling again after close() starts a fresh session cleanly
      const afterClose = await client.callTool("add", { a: 4, b: 5 });
      expect(afterClose.content).toEqual([{ type: "text", text: "9" }]);
      await client.close();
      expect(fixture.liveSessions.size).toBe(0);
    } finally {
      await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
    }
  });

  it("closes per-run clients with DELETE leaving 0 leaked sessions on server (McpHttpClient and McpAutoClient)", async () => {
    const fixture = createStatefulMcpHttpServer();
    await new Promise<void>((resolve) => fixture.server.listen(0, "127.0.0.1", resolve));
    const port = (fixture.server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/mcp`;
    try {
      for (let i = 0; i < 25; i += 1) {
        const c = i % 2 === 0 ? new McpHttpClient({ url }) : new McpAutoClient({ url });
        const r = await c.callTool("add", { a: i, b: 2 });
        expect(r.content).toEqual([{ type: "text", text: String(i + 2) }]);
        await c.close();
      }
      expect(fixture.liveSessions.size).toBe(0);
      expect(fixture.deleteCount).toBe(25);
    } finally {
      await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
    }
  });

  it("recovers cleanly when a real HTTP server closes idle keep-alive sockets and never duplicates tools/call", async () => {
    const http = await import("node:http");
    let toolCalls = 0;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk.toString(); });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}") as { id?: number | string; method?: string; params?: { arguments?: { a?: number; b?: number } } };
        if (msg.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "idle-test", version: "1.0.0" } } }));
          return;
        }
        if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (msg.method === "tools/call") {
          toolCalls += 1;
          const a = Number(msg.params?.arguments?.a ?? 0);
          const b = Number(msg.params?.arguments?.b ?? 0);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: String(a + b) }] } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "add_numbers", description: "Add", inputSchema: { type: "object" } }] } }));
      });
    });
    server.keepAliveTimeout = 100;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const client = new McpHttpClient({ url: `http://127.0.0.1:${port}/mcp` });
    try {
      const r1 = await client.callTool("add_numbers", { a: 2, b: 3 });
      expect(JSON.stringify(r1)).toContain("5");
      // Wait past server.keepAliveTimeout so the server closes the pooled idle socket.
      await new Promise((r) => setTimeout(r, 180));
      const r2 = await client.callTool("add_numbers", { a: 10, b: 7 });
      expect(JSON.stringify(r2)).toContain("17");
      await new Promise((r) => setTimeout(r, 180));
      const r3 = await client.callTool("add_numbers", { a: 20, b: 22 });
      expect(JSON.stringify(r3)).toContain("42");
      expect(toolCalls).toBe(3);
    } finally {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not resend a tools/call after the server already received it and returned HTTP 500", async () => {
    const http = await import("node:http");
    let toolCalls = 0;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk.toString(); });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}") as { id?: number | string; method?: string };
        if (msg.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "once-test", version: "1.0.0" } } }));
          return;
        }
        if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (msg.method === "tools/call") {
          toolCalls += 1;
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("server error after side effect");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const client = new McpHttpClient({ url: `http://127.0.0.1:${port}/mcp` });
    try {
      await expect(client.callTool("charge_card", { amount: 10 })).rejects.toThrow(/MCP HTTP/i);
      expect(toolCalls).toBe(1);
    } finally {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
