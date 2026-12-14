import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startAgentServer, type AgentServerHandle } from "../agent-server.js";
import { createAgentServerTelemetryMount } from "./telemetry.js";
import { startFrontServer, type FrontServer } from "../front-server.js";
import { ServeOriginPolicy } from "../origin-policy.js";
import { serveTokenDigest } from "../token.js";
import { SERVE_MOUNTS } from "./index.js";

const TOKEN = "serve_telemetry_test_token_000000000000";
const FIXTURE_KEY = ["phc", "agentserverkey0123456789abcdef012"].join("_");
const FAKE_TOKEN = ["ghp", "agentserversecret0123456789abcdef0123"].join("_");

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
const fronts: FrontServer[] = [];
const agentServers: AgentServerHandle[] = [];

afterEach(async () => {
  await Promise.all(agentServers.splice(0).map((s) => s.close()));
  await Promise.all(fronts.splice(0).map((f) => f.close(500)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Agent Server telemetry mount, lifecycle events, and crash capture", () => {
  it("serves /api/telemetry/status, /api/telemetry/toggle, /api/telemetry/events and enforces operator-only toggle under project auth", async () => {
    const sink = await startPostHogSink();
    const configDir = mkdtempSync(path.join(tmpdir(), "omega-as-tel-"));
    dirs.push(configDir);

    const tel = createAgentServerTelemetryMount({
      configDir,
      env: {},
      apiKey: FIXTURE_KEY,
      host: sink.url,
      allowInTest: true
    });

    try {
      // 1. Under project auth, a non-operator user principal gets 403 on POST /api/telemetry/toggle
      const authFront = await startFrontServer({
        host: "127.0.0.1",
        port: 0,
        tokenDigest: serveTokenDigest(TOKEN),
        upstream: { host: "127.0.0.1", port: 1, token: "unused" },
        origins: new ServeOriginPolicy([]),
        studioPage: false,
        health: () => ({ status: 200, body: { status: "ok", worker: "ready", deployment: null } }),
        draining: () => false,
        mounts: [tel.mount, ...SERVE_MOUNTS],
        authenticate: async (req) => (req.headers.authorization === "Bearer user_tok" ? { kind: "user", id: "alice" } : undefined),
        auth: { "runs:read": () => true }
      });
      fronts.push(authFront);
      const denied = await fetch(`http://127.0.0.1:${authFront.port}/api/telemetry/toggle`, {
        method: "POST",
        headers: { authorization: "Bearer user_tok", "content-type": "application/json" },
        body: JSON.stringify({ enabled: false })
      });
      expect(denied.status).toBe(403);

      // 2. Operator (deployment token) succeeds on status, events, and toggle
      const front = await startFrontServer({
        host: "127.0.0.1",
        port: 0,
        tokenDigest: serveTokenDigest(TOKEN),
        upstream: { host: "127.0.0.1", port: 1, token: "unused" },
        origins: new ServeOriginPolicy([]),
        studioPage: false,
        health: () => ({ status: 200, body: { status: "ok", worker: "ready", deployment: null } }),
        draining: () => false,
        mounts: [tel.mount, ...SERVE_MOUNTS]
      });
      fronts.push(front);
      const base = `http://127.0.0.1:${front.port}`;

      const status = await fetch(`${base}/api/telemetry/status`, {
        headers: { authorization: `Bearer ${TOKEN}` }
      });
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({
        enabled: true,
        userEnabled: true,
        configured: true,
        source: "default"
      });

      const ev = await fetch(`${base}/api/telemetry/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          event: "studio_trace_forked",
          properties: { fork_kind: "edit", has_patch: true, has_breakpoints: false, outcome: "started", secretInput: FAKE_TOKEN }
        })
      });
      expect(ev.status).toBe(202);
      expect(await ev.json()).toEqual({ accepted: 1, dropped: 0, enabled: true });

      await tel.uiForwarder.flush(300);
      expect(sink.batches.length).toBe(1);
      const sent = sink.batches[0]!.batch[0]!;
      expect(sent.event).toBe("studio_trace_forked");
      expect(JSON.stringify(sent)).not.toContain(FAKE_TOKEN);
      expect(Object.hasOwn(sent.properties, "secretInput")).toBe(false);

      // Toggle off -> writes ~/.omega/telemetry.json and prevents subsequent captures
      const off = await fetch(`${base}/api/telemetry/toggle`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ enabled: false })
      });
      expect(off.status).toBe(200);
      expect(JSON.parse(readFileSync(path.join(configDir, "telemetry.json"), "utf8")).telemetry).toBe(false);

      const batchesBefore = sink.batches.length;
      tel.serverClient.capture("server_started", { mode: "serve", entry_count: 1 });
      await tel.shutdown();
      expect(sink.batches.length).toBe(batchesBefore);
    } finally {
      await tel.shutdown();
      await sink.close();
    }
  });

  it("emits server_started / server_stopped on real startAgentServer and sends 0 requests when OMEGA_TELEMETRY=0", async () => {
    const sink = await startPostHogSink();
    const projectDir = mkdtempSync(path.join(tmpdir(), "omega-as-proj-"));
    const configDir = mkdtempSync(path.join(tmpdir(), "omega-as-cfg-"));
    dirs.push(projectDir, configDir);

    writeFileSync(
      path.join(projectDir, "agent.mjs"),
      `export const workflow = {\n` +
      `  id: "ping", name: "Ping", entryNodeIds: ["input"], outputNodeId: "final",\n` +
      `  nodes: [{ id: "input", kind: "input" }, { id: "final", kind: "output" }],\n` +
      `  edges: [{ id: "e1", source: "input", target: "final" }]\n` +
      `};\n`,
      "utf8"
    );
    writeFileSync(
      path.join(projectDir, "omega.studio.json"),
      JSON.stringify({ name: "tel-proj", entries: [{ id: "ping", kind: "workflow", module: "./agent.mjs", export: "workflow" }] }),
      "utf8"
    );

    try {
      const enabledServer = await startAgentServer({
        projectPath: projectDir,
        storePath: path.join(projectDir, "runs.sqlite"),
        token: TOKEN,
        host: "127.0.0.1",
        port: 0,
        studio: false,
        telemetry: {
          configDir,
          env: {},
          apiKey: FIXTURE_KEY,
          host: sink.url,
          allowInTest: true
        }
      });
      agentServers.push(enabledServer);

      const statusRes = await fetch(`${enabledServer.url}/api/telemetry/status`, {
        headers: { authorization: `Bearer ${TOKEN}` }
      });
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toMatchObject({ enabled: true, configured: true });

      await enabledServer.close();
      agentServers.length = 0;

      const events = sink.batches.flatMap((b) => b.batch);
      const started = events.find((e) => e.event === "server_started");
      const stopped = events.find((e) => e.event === "server_stopped");
      expect(started).toBeDefined();
      expect(started!.properties).toMatchObject({
        surface: "agent-server",
        mode: "serve",
        studio_enabled: false,
        entry_count: 1,
        adapter_count: 1,
        store_kind: "sqlite"
      });
      expect(stopped).toBeDefined();
      expect(stopped!.properties).toMatchObject({ mode: "serve", graceful: true });
      // Ensure project name / filesystem path never leaked
      expect(JSON.stringify(events)).not.toContain(projectDir);
      expect(JSON.stringify(events)).not.toContain("tel-proj");

      // Opt-out proof: OMEGA_TELEMETRY=0 -> 0 new HTTP requests
      const countBefore = sink.batches.length;
      const disabledServer = await startAgentServer({
        projectPath: projectDir,
        storePath: path.join(projectDir, "runs-2.sqlite"),
        token: TOKEN,
        host: "127.0.0.1",
        port: 0,
        studio: false,
        telemetry: {
          configDir,
          env: { OMEGA_TELEMETRY: "0" },
          apiKey: FIXTURE_KEY,
          host: sink.url,
          allowInTest: true
        }
      });
      agentServers.push(disabledServer);
      await disabledServer.close();
      agentServers.length = 0;
      expect(sink.batches.length).toBe(countBefore);
    } finally {
      await sink.close();
    }
  }, 60_000);
});
