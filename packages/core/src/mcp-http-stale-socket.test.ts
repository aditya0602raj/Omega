import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { McpHttpClient } from "./index.js";

/**
 * A Streamable HTTP MCP server on a raw socket that keeps each connection alive without a `Keep-Alive: timeout=`
 * hint and destroys it after `idleMs` of silence, the way a proxy or a server with a short idle timeout does. Every
 * `tools/call` it parses is counted, so a request sent twice shows up.
 */
function shortIdleMcpServer(
  idleMs: number,
): Promise<{ readonly server: Server; readonly url: string; readonly toolCalls: () => number }> {
  let toolCalls = 0;
  const server = createServer((socket: Socket) => {
    let buffered = "";
    let idle: NodeJS.Timeout | undefined;
    socket.on("error", () => undefined);
    socket.on("close", () => clearTimeout(idle));
    socket.on("data", (chunk) => {
      clearTimeout(idle);
      buffered += chunk.toString("utf8");
      for (;;) {
        const headEnd = buffered.indexOf("\r\n\r\n");
        if (headEnd < 0) return;
        const head = buffered.slice(0, headEnd);
        const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
        if (buffered.length < headEnd + 4 + length) return;
        const body = buffered.slice(headEnd + 4, headEnd + 4 + length);
        buffered = buffered.slice(headEnd + 4 + length);
        const message =
          body.length > 0 ? (JSON.parse(body) as { id?: number; method?: string }) : {};
        let reply = "";
        if (message.method === "initialize") {
          reply = JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "short-idle", version: "1" },
            },
          });
        } else if (message.method === "tools/call") {
          toolCalls += 1;
          reply = JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: String(toolCalls) }] },
          });
        }
        const status = reply.length > 0 ? "200 OK" : "202 Accepted";
        socket.write(
          `HTTP/1.1 ${status}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(reply)}\r\n` +
            `connection: keep-alive\r\n\r\n${reply}`,
        );
        idle = setTimeout(() => socket.destroy(), idleMs);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}/mcp`, toolCalls: () => toolCalls });
    });
  });
}

/** Keep the event loop busy, as a process running thousands of agents does, so no socket event is read meanwhile. */
function blockEventLoop(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* busy */
  }
}

describe("McpHttpClient over pooled connections the server closed while idle", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) =>
      server === undefined ? resolve() : server.close(() => resolve()),
    );
    server = undefined;
  });

  it("sends each tools/call once and on a live connection after the event loop was busy past the server's idle timeout", {
    timeout: 20_000,
  }, async () => {
    // A 1 s idle timeout: much shorter would let a loaded test process race the server's close with its ordinary
    // next request, which no client can avoid; the busy loop below is what makes the stale connection here.
    const fixture = await shortIdleMcpServer(1_000);
    server = fixture.server;
    const client = new McpHttpClient({ url: fixture.url });
    try {
      const results = await Promise.all(
        [1, 2, 3, 4].map((a) => client.callTool("add", { a, b: 1 })),
      );
      expect(results).toHaveLength(4);
      let sent = 4;
      for (let round = 0; round < 3; round += 1) {
        // The server closes every pooled connection while this process is busy; the next calls run right after.
        const due = new Promise<void>((resolve) => setTimeout(resolve, 1_100));
        blockEventLoop(1_300);
        await due;
        const outcomes = await Promise.allSettled(
          [1, 2, 3, 4].map((a) => client.callTool("add", { a, b: round })),
        );
        sent += 4;
        expect(outcomes.filter((outcome) => outcome.status === "rejected")).toEqual([]);
      }
      expect(fixture.toolCalls()).toBe(sent);
    } finally {
      await client.close();
    }
  });
});

describe("McpHttpClient lets socket events run before a request it never sends twice", () => {
  it("sends a tools/call only after events already queued have run, and an initialize without waiting", async () => {
    // Whether a pooled connection's close is read in time depends on the runtime's HTTP client (newer Node releases
    // skip it on their own), so this pins the wait itself on every runtime: an event queued before the request has run.
    let queuedEventRan = false;
    const sentAfterQueuedEvent = new Map<string, boolean>();
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { id?: number; method: string };
      sentAfterQueuedEvent.set(body.method, queuedEventRan);
      if (body.id === undefined) return new Response(null, { status: 202 });
      const result =
        body.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "stub", version: "1" },
            }
          : { content: [{ type: "text", text: "3" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = new McpHttpClient({ url: "http://127.0.0.1:9/mcp", fetch: fetchImpl });
    try {
      setImmediate(() => {
        queuedEventRan = true;
      });
      await client.ping();
      expect(sentAfterQueuedEvent.get("initialize")).toBe(false);
      queuedEventRan = false;
      setImmediate(() => {
        queuedEventRan = true;
      });
      await client.callTool("add", { a: 1, b: 2 });
      expect(sentAfterQueuedEvent.get("tools/call")).toBe(true);
    } finally {
      await client.close();
    }
  });
});
