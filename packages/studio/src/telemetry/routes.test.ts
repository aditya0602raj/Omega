import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryWorkflowRunStore, type AgentWorkflow } from "@omega/core";
import { withStudioToken } from "@omega/studio-protocol";
import { startStudioServer, type StudioServerHandle } from "../server.js";

const TOKEN = "studio_tel_test_token_000000000000000000000";
const FIXTURE_KEY = ["phc", "studiotestkey0123456789abcdef0123"].join("_");
const FAKE_SECRET = ["sk", "proj", "studiofixturesecret0123456789"].join("-");

const workflow: AgentWorkflow = {
  id: "echo",
  name: "Echo",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [{ id: "input", kind: "input" }, { id: "final", kind: "output" }],
  edges: [{ id: "input-final", source: "input", target: "final" }]
};

async function startPostHogSink() {
  const batches: Array<{ api_key: string; batch: Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> }> = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        batches.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        /* ignore */
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":1}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    batches,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const dirs: string[] = [];
const servers: StudioServerHandle[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Studio backend /api/telemetry/* routes and lifecycle", () => {
  it("exposes status/toggle/events, persists opt-out to ~/.omega/telemetry.json, forwards scrubbed UI events, and sends 0 requests when disabled", async () => {
    const sink = await startPostHogSink();
    const configDir = mkdtempSync(path.join(tmpdir(), "omega-studio-tel-"));
    dirs.push(configDir);

    try {
      const server = await startStudioServer({
        token: TOKEN,
        fixture: { workflow },
        store: new InMemoryWorkflowRunStore(),
        telemetry: {
          configDir,
          env: {},
          apiKey: FIXTURE_KEY,
          host: sink.url,
          allowInTest: true,
          flushIntervalMs: 250
        }
      });
      servers.push(server);

      const authed = (urlPath: string, init?: RequestInit) =>
        fetch(`${server.url}${urlPath}`, withStudioToken(TOKEN, init));

      // Unauthenticated requests are refused by Studio token gate.
      expect((await fetch(`${server.url}/api/telemetry/status`)).status).toBe(401);

      // Authenticated status reflects enabled + configured.
      const statusRes = await authed("/api/telemetry/status");
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toEqual({
        enabled: true,
        userEnabled: true,
        configured: true,
        source: "default"
      });

      // Forward UI event + scrubbed crash + unknown event (dropped) + non-allow-listed keys (stripped).
      const eventsRes = await authed("/api/telemetry/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          events: [
            {
              event: "studio_opened",
              properties: { server_mode: "dev", embedded: false, theme: "dark", entry_count_bucket: "1", prompt: "SECRET PROMPT" }
            },
            {
              event: "$exception",
              properties: {
                $exception_type: "Error",
                $exception_message: `Crash at /Users/alice/app/index.tsx with ${FAKE_SECRET}`,
                $exception_stack_trace_raw: `Error\n  at render (/Users/alice/app/packages/studio-ui/src/app/App.tsx:12:3)`,
                $exception_fingerprint: "0123456789abcdef",
                $exception_handled: false,
                component: "error-boundary"
              }
            },
            {
              event: "unauthorized_event",
              properties: { leak: "nope" }
            }
          ]
        })
      });
      expect(eventsRes.status).toBe(202);
      expect(await eventsRes.json()).toEqual({ accepted: 2, dropped: 1, enabled: true });

      // Close server so lifecycle + UI batches flush.
      await server.close();
      servers.length = 0;

      const allEvents = sink.batches.flatMap((b) => b.batch);
      const names = allEvents.map((e) => e.event);
      expect(names).toContain("studio_server_started");
      expect(names).toContain("studio_server_stopped");
      expect(names).toContain("studio_opened");
      expect(names).toContain("$exception");
      expect(names).not.toContain("unauthorized_event");

      const serialized = JSON.stringify(allEvents);
      expect(serialized).not.toContain("SECRET PROMPT");
      expect(serialized).not.toContain("/Users/alice");
      expect(serialized).not.toContain(FAKE_SECRET);

      // Now toggle OFF via API on a fresh server sharing the same configDir -> 0 additional requests!
      const beforeOptOutCount = sink.batches.length;
      const server2 = await startStudioServer({
        token: TOKEN,
        fixture: { workflow },
        store: new InMemoryWorkflowRunStore(),
        telemetry: {
          configDir,
          env: {},
          apiKey: FIXTURE_KEY,
          host: sink.url,
          allowInTest: true,
          skipLifecycle: true
        }
      });
      servers.push(server2);

      const toggleRes = await fetch(`${server2.url}/api/telemetry/toggle`, withStudioToken(TOKEN, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false })
      }));
      expect(toggleRes.status).toBe(200);
      expect(await toggleRes.json()).toEqual({
        enabled: false,
        userEnabled: false,
        configured: true,
        source: "config"
      });

      const persisted = JSON.parse(readFileSync(path.join(configDir, "telemetry.json"), "utf8")) as { telemetry: boolean };
      expect(persisted.telemetry).toBe(false);

      const afterOff = await fetch(`${server2.url}/api/telemetry/events`, withStudioToken(TOKEN, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "studio_opened", properties: { server_mode: "dev" } })
      }));
      expect(afterOff.status).toBe(202);
      expect(await afterOff.json()).toEqual({ accepted: 0, dropped: 1, enabled: false });

      await server2.close();
      servers.length = 0;
      expect(sink.batches.length).toBe(beforeOptOutCount);
    } finally {
      await sink.close();
    }
  });
});
