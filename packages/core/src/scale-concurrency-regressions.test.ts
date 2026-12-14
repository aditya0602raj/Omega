import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeDefaultTraceEgress,
  createAgentProcessKernel,
  createDurableProcessKernel,
  createOmega,
  createRetryingModelProvider,
  createTrajectDB,
  createTrajectDBTraceSink,
  OtelEgressSink,
  TrajectClient,
  type AgentProcessKernelPostgresQueryClient,
  type ModelProvider,
  type ModelRequest,
  type ThreadStore,
  type TraceEvent
} from "./index.js";
import { InMemoryThreadStore } from "./thread-memory.js";
import { createAgentProcessKernelPostgresSnapshotStore } from "./harness-os/runtime/durable-process-kernel.js";
import {
  closePostgresBridgePools,
  runPostgresStatementAsync,
  runPsqlStatement
} from "./harness-os/runtime/psql-bridge.js";

const REQ = { agent: {}, messages: [], tools: [], modalities: ["text"] } as unknown as ModelRequest;

// libpq settings that send psql-bridge to psql; cleared so a developer's environment cannot change which path runs.
const LIBPQ_ENV_NAMES = ["PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPASSFILE", "PGSERVICE",
  "PGSERVICEFILE", "PGSYSCONFDIR", "PGSSLMODE", "PGREQUIRESSL", "PGSSLCERT", "PGSSLKEY", "PGSSLROOTCERT", "PGOPTIONS"];
function clearLibpqEnv(): void {
  for (const name of LIBPQ_ENV_NAMES) vi.stubEnv(name, "");
}

async function startMockTrajectBatchServer(latencyMs = 0): Promise<{
  readonly baseUrl: string;
  readonly trajectories: Map<string, { stepSpans: number; runSpans: number }>;
  readonly stats: { batchRequests: number; singleRequests: number; scoreRequests: number; maxConcurrent: number; totalSpans: number };
  readonly close: () => Promise<void>;
}> {
  const trajectories = new Map<string, { stepSpans: number; runSpans: number }>();
  const stats = { batchRequests: 0, singleRequests: 0, scoreRequests: 0, maxConcurrent: 0, totalSpans: 0 };
  let inFlight = 0;

  const recordSpan = (span: Record<string, unknown>): void => {
    stats.totalSpans += 1;
    const attrs = span["attributes"] as Record<string, unknown> | undefined;
    const trjId = typeof attrs?.["omega.trajectory_id"] === "string" ? attrs["omega.trajectory_id"] : "unknown";
    const entry = trajectories.get(trjId) ?? { stepSpans: 0, runSpans: 0 };
    if (span["kind"] === "AGENT") entry.runSpans += 1;
    else entry.stepSpans += 1;
    trajectories.set(trjId, entry);
  };

  const server: Server = createServer((req, res) => {
    inFlight += 1;
    if (inFlight > stats.maxConcurrent) stats.maxConcurrent = inFlight;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const finish = (): void => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        const parsed = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
        if (req.url === "/api/v1/spans/batch" && Array.isArray(parsed["spans"])) {
          stats.batchRequests += 1;
          for (const s of parsed["spans"]) {
            if (s && typeof s === "object") recordSpan(s as Record<string, unknown>);
          }
        } else if (req.url === "/api/v1/spans") {
          stats.singleRequests += 1;
          recordSpan(parsed);
        } else if (req.url === "/api/v1/scores") {
          stats.scoreRequests += 1;
        }
        inFlight -= 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      };
      if (latencyMs > 0) setTimeout(finish, latencyMs);
      else finish();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    trajectories,
    stats,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  };
}

// Run the mock PostgreSQL v3.0 TCP wire server on its own worker thread (like an external Postgres process)
// so synchronous main-thread calls via Atomics.wait never deadlock against the server's own event loop.
async function startExternalMockPgServer(): Promise<{
  readonly port: number;
  readonly getStats: () => Promise<{ connections: number; queries: number }>;
  readonly close: () => Promise<void>;
}> {
  const script = `
    const { parentPort } = require("node:worker_threads");
    const net = require("node:net");
    let connections = 0;
    let queries = 0;
    const sockets = new Set();
    const buildMsg = (type, body) => {
      const out = Buffer.alloc(1 + 4 + body.length);
      out[0] = type.charCodeAt(0);
      out.writeInt32BE(4 + body.length, 1);
      body.copy(out, 5);
      return out;
    };
    const server = net.createServer((socket) => {
      connections += 1;
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      let handshakeDone = false;
      let buf = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          if (!handshakeDone) {
            if (buf.length < 4) return;
            const len = buf.readInt32BE(0);
            if (buf.length < len) return;
            if (len === 8 && buf.readInt32BE(4) === 80877103) {
              buf = buf.subarray(8);
              socket.write(Buffer.from("N"));
              continue;
            }
            buf = buf.subarray(len);
            handshakeDone = true;
            const authOk = Buffer.alloc(4);
            authOk.writeInt32BE(0, 0);
            socket.write(Buffer.concat([buildMsg("R", authOk), buildMsg("Z", Buffer.from("I"))]));
          } else {
            if (buf.length < 5) return;
            const type = String.fromCharCode(buf[0]);
            const len = buf.readInt32BE(1);
            if (buf.length < 1 + len) return;
            buf = buf.subarray(1 + len);
            if (type === "Q") {
              queries += 1;
              const colName = Buffer.from("res\\0", "utf8");
              const td = Buffer.alloc(2 + colName.length + 18);
              td.writeInt16BE(1, 0);
              colName.copy(td, 2);
              const val = Buffer.from("[]", "utf8");
              const dr = Buffer.alloc(2 + 4 + val.length);
              dr.writeInt16BE(1, 0);
              dr.writeInt32BE(val.length, 2);
              val.copy(dr, 6);
              socket.write(Buffer.concat([
                buildMsg("T", td),
                buildMsg("D", dr),
                buildMsg("C", Buffer.from("SELECT 1\\0")),
                buildMsg("Z", Buffer.from("I"))
              ]));
            }
          }
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      parentPort.postMessage({ type: "ready", port: server.address().port });
    });
    parentPort.on("message", (msg) => {
      if (msg.type === "stats") {
        parentPort.postMessage({ type: "stats", connections, queries });
      } else if (msg.type === "close") {
        for (const s of sockets) s.destroy();
        server.close(() => process.exit(0));
      }
    });
  `;
  const worker = new Worker(script, { eval: true });
  const port = await new Promise<number>((resolve, reject) => {
    worker.once("error", reject);
    worker.on("message", (msg: { type: string; port?: number }) => {
      if (msg.type === "ready" && typeof msg.port === "number") resolve(msg.port);
    });
  });
  return {
    port,
    getStats: () =>
      new Promise((resolve) => {
        const onMsg = (msg: { type: string; connections?: number; queries?: number }) => {
          if (msg.type === "stats") {
            worker.off("message", onMsg);
            resolve({ connections: msg.connections ?? 0, queries: msg.queries ?? 0 });
          }
        };
        worker.on("message", onMsg);
        worker.postMessage({ type: "stats" });
      }),
    close: async () => {
      worker.postMessage({ type: "close" });
      await worker.terminate();
    }
  };
}

describe("Scale and concurrency hardening regressions", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await closeDefaultTraceEgress();
    closePostgresBridgePools();
  });

  it("retains 100% of 2,000+ concurrent live TrajectDB runs without evicting active runs", async () => {
    const server = await startMockTrajectBatchServer(0);
    const client = new TrajectClient({ baseUrl: server.baseUrl, maxRetries: 0 });
    try {
      const db = createTrajectDB({ remoteClient: client });
      const sink = createTrajectDBTraceSink(db, { agentId: "scale-agent", surface: "harness" });
      const N = 2_048;
      const nowIso = new Date().toISOString();

      for (let i = 0; i < N; i += 1) {
        sink.record({
          id: `s_${i}`,
          traceId: `trace_${i}`,
          runId: `run_${i}`,
          kind: "run.started",
          timestamp: nowIso,
          data: { agent: "scale-agent", input: `task ${i}` }
        } as TraceEvent);
      }
      expect(db.size).toBe(N);

      for (let i = 0; i < N; i += 1) {
        sink.record({
          id: `t_${i}`,
          traceId: `trace_${i}`,
          runId: `run_${i}`,
          kind: "tool.finished",
          timestamp: nowIso,
          data: { tool: "lookup", durationMs: 5, output: "ok" }
        } as TraceEvent);
        sink.record({
          id: `f_${i}`,
          traceId: `trace_${i}`,
          runId: `run_${i}`,
          kind: "run.finished",
          timestamp: nowIso,
          data: { ok: true }
        } as TraceEvent);
      }

      await db.flushRemote(true);
      expect(db.remoteSyncErrorCount).toBe(0);
      expect(server.trajectories.size).toBe(N);
      let completeCount = 0;
      for (const counts of server.trajectories.values()) {
        if (counts.stepSpans === 1 && counts.runSpans === 1) completeCount += 1;
      }
      expect(completeCount).toBe(N);
      expect(db.size).toBeLessThanOrEqual(512);
    } finally {
      client.close();
      await server.close();
    }
  }, 20_000);

  it("batches and parallelizes TrajectDB remote export via /api/v1/spans/batch", async () => {
    const server = await startMockTrajectBatchServer(15);
    const client = new TrajectClient({ baseUrl: server.baseUrl, maxRetries: 0 });
    try {
      const db = createTrajectDB({ remoteClient: client });
      const runs = 200;
      const stepsPerRun = 10;
      const started = performance.now();

      for (let r = 0; r < runs; r += 1) {
        const trj = db.beginTrajectory({ trajectoryId: `trj_b_${r}`, runId: `rb_${r}`, agentId: "batch-agent" });
        for (let s = 0; s < stepsPerRun; s += 1) {
          db.recordStep(trj.trajectoryId, {
            action: { kind: "tool", name: "step_tool" },
            outcome: { ok: true, reward: 1, latencyMs: 1 }
          });
        }
        db.finishTrajectory(trj.trajectoryId, "succeeded");
      }

      await db.flushRemote(false);
      const elapsedMs = performance.now() - started;

      expect(db.remoteSyncErrorCount).toBe(0);
      expect(server.stats.totalSpans).toBe(runs * (stepsPerRun + 1));
      expect(server.stats.batchRequests).toBeGreaterThan(0);
      expect(server.stats.singleRequests).toBe(0);
      expect(server.stats.maxConcurrent).toBeGreaterThan(1);
      expect(elapsedMs).toBeLessThan(5_000);
    } finally {
      client.close();
      await server.close();
    }
  }, 15_000);

  it("delivers 1,000 concurrent OtelEgressSink traces with 0 drops and prevents orphan spans on eviction", async () => {
    const exportedSpans: Array<{ traceId: string; spanId: string; parentSpanId?: string }> = [];
    const fetchStub = (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: Array<{ traceId: string; spanId: string; parentSpanId?: string }> }> }>;
      };
      for (const rs of body.resourceSpans ?? []) {
        for (const ss of rs.scopeSpans ?? []) {
          for (const sp of ss.spans ?? []) {
            exportedSpans.push(sp);
          }
        }
      }
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;

    const sink = new OtelEgressSink({
      flushOnExit: false,
      endpoint: "http://collector.test:4318",
      fetch: fetchStub
    });

    const N = 1_000;
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const ts = (offset: number) => new Date(baseMs + offset).toISOString();

    for (let i = 0; i < N; i += 1) {
      const traceId = `trace-scale-${i}`;
      const runId = `run-scale-${i}`;
      sink.record({ id: `e1_${i}`, traceId, runId, kind: "run.started", timestamp: ts(0), data: { agentId: "a" } });
      sink.record({ id: `e2_${i}`, traceId, runId, kind: "model.requested", timestamp: ts(1), data: { model: "m" } });
      sink.record({ id: `e3_${i}`, traceId, runId, kind: "model.responded", timestamp: ts(2), data: { model: "m" } });
      sink.record({ id: `e4_${i}`, traceId, runId, kind: "tool.started", timestamp: ts(3), data: { tool: "add" } });
    }
    for (let i = 0; i < N; i += 1) {
      const traceId = `trace-scale-${i}`;
      const runId = `run-scale-${i}`;
      sink.record({ id: `e5_${i}`, traceId, runId, kind: "tool.finished", timestamp: ts(4), data: { tool: "add" } });
      sink.record({ id: `e6_${i}`, traceId, runId, kind: "run.finished", timestamp: ts(5), data: {} });
    }
    await sink.flush();
    const stats = sink.stats();
    expect(stats.dropped.queue_full).toBe(0);
    expect(stats.recorded).toBe(N * 6);
    expect(exportedSpans.length).toBe(N * 3); // invoke_agent + chat + execute_tool per run

    const spanIds = new Set(exportedSpans.map((s) => s.spanId));
    const orphans = exportedSpans.filter((s) => s.parentSpanId && !spanIds.has(s.parentSpanId));
    expect(orphans).toHaveLength(0);
    sink.close();

    // Tombstone check when maxQueue IS exceeded: 0 orphan spans exported.
    const smallSpans: Array<{ traceId: string; spanId: string; parentSpanId?: string }> = [];
    const smallSink = new OtelEgressSink({
      flushOnExit: false,
      endpoint: "http://collector.test:4318",
      maxQueue: 4,
      fetch: (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: Array<{ traceId: string; spanId: string; parentSpanId?: string }> }> }>;
        };
        for (const rs of body.resourceSpans ?? []) {
          for (const ss of rs.scopeSpans ?? []) {
            for (const sp of ss.spans ?? []) smallSpans.push(sp);
          }
        }
        return new Response("{}", { status: 200 });
      }) as typeof globalThis.fetch
    });
    for (let i = 0; i < 6; i += 1) {
      smallSink.record({ id: `s1_${i}`, traceId: `t_${i}`, runId: `r_${i}`, kind: "run.started", timestamp: ts(i), data: { agentId: "a" } });
    }
    smallSink.record({ id: "late_tool_s", traceId: "t_0", runId: "r_0", kind: "tool.started", timestamp: ts(10), data: { tool: "add" } });
    smallSink.record({ id: "late_tool_f", traceId: "t_0", runId: "r_0", kind: "tool.finished", timestamp: ts(11), data: { tool: "add" } });
    smallSink.record({ id: "late_run_f", traceId: "t_0", runId: "r_0", kind: "run.finished", timestamp: ts(12), data: {} });
    await smallSink.flush();
    const smallSpanIds = new Set(smallSpans.map((s) => s.spanId));
    const smallOrphans = smallSpans.filter((s) => s.parentSpanId && !smallSpanIds.has(s.parentSpanId));
    expect(smallOrphans).toHaveLength(0);
    expect(smallSink.stats().dropped.queue_full).toBeGreaterThanOrEqual(5);
    smallSink.close();
  }, 15_000);

  it("enforces atomic once-only resumeHandoff across sequential, concurrent, and multi-app deliveries", async () => {
    let securityRuns = 0;
    const key = "test-handoff-signing-key-32bytes!";

    const makeApp = () => {
      let triageTurn = 0;
      const triageModel: ModelProvider = {
        id: "mock:triage",
        supports: ["text", "tools"],
        async generate() {
          triageTurn += 1;
          if (triageTurn === 1) {
            return {
              content: "",
              toolCalls: [{ id: "tc-h1", name: "omega_handoff", arguments: { agent: "security", reason: "lock account" } }]
            };
          }
          return { content: "handed off" };
        }
      };
      const securityModel: ModelProvider = {
        id: "mock:security",
        supports: ["text"],
        async generate() {
          securityRuns += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { content: `account-locked-run-${securityRuns}` };
        }
      };
      const app = createOmega({ providers: [triageModel, securityModel] });
      app.registerAgent({
        id: "triage",
        name: "Triage",
        model: "mock:triage",
        instructions: "Route security issues.",
        handoffs: ["security"],
        handoffPolicies: [{ toAgentId: "security", requireApproval: true }]
      });
      app.registerAgent({
        id: "security",
        name: "Security",
        model: "mock:security",
        instructions: "Lock compromised accounts."
      });
      return app;
    };

    const appA = makeApp();
    const appB = makeApp();

    const first = await appA.run("triage", "Someone changed my password.", {
      maxHandoffs: 1,
      approveHandoff: async () => ({ defer: true }),
      handoffPendingKey: key
    });
    const pending = first.metadata?.handoffPending;
    expect(pending).toBeDefined();

    const concurrentResults = await Promise.all([
      appA.resumeHandoff(pending as never, { approved: true, reviewerId: "op-1" }, { handoffPendingKey: key }),
      appA.resumeHandoff(pending as never, { approved: true, reviewerId: "op-2" }, { handoffPendingKey: key }),
      appB.resumeHandoff(pending as never, { approved: true, reviewerId: "op-3" }, { handoffPendingKey: key }),
      appB.resumeHandoff(pending as never, { approved: true, reviewerId: "op-4" }, { handoffPendingKey: key }),
      appA.resumeHandoff(pending as never, { approved: true, reviewerId: "op-5" }, { handoffPendingKey: key })
    ]);
    const seqResult = await appB.resumeHandoff(pending as never, { approved: true, reviewerId: "op-6" }, { handoffPendingKey: key });

    expect(securityRuns).toBe(1);
    for (const res of [...concurrentResults, seqResult]) {
      expect(res.content).toBe("account-locked-run-1");
    }
  });

  it("resumeHandoff claims through a shared threadStore across processes, fails closed, and forgets failures", async () => {
    const key = "test-handoff-signing-key-32bytes!";
    const makeApp = (threadStore: ThreadStore | undefined, security: () => Promise<string>) => {
      let triageTurn = 0;
      const triageModel: ModelProvider = {
        id: "mock:triage",
        supports: ["text", "tools"],
        async generate() {
          triageTurn += 1;
          return triageTurn === 1
            ? { content: "", toolCalls: [{ id: "tc-h1", name: "omega_handoff", arguments: { agent: "security", reason: "lock" } }] }
            : { content: "handed off" };
        }
      };
      const securityModel: ModelProvider = { id: "mock:security", supports: ["text"], async generate() { return { content: await security() }; } };
      const app = createOmega({ providers: [triageModel, securityModel], ...(threadStore !== undefined ? { threadStore } : {}) });
      app.registerAgent({ id: "triage", name: "Triage", model: "mock:triage", instructions: "Route.", handoffs: ["security"], handoffPolicies: [{ toAgentId: "security", requireApproval: true }] });
      app.registerAgent({ id: "security", name: "Security", model: "mock:security", instructions: "Lock." });
      return app;
    };
    // A fresh source app per record: its triage model hands off on its first turn only.
    const pendingOf = async () => {
      const first = await makeApp(undefined, async () => "unused").run("triage", "Someone changed my password.", { maxHandoffs: 1, approveHandoff: async () => ({ defer: true }), handoffPendingKey: key });
      const pending = first.metadata?.handoffPending as { id: string } | undefined;
      expect(pending).toBeDefined();
      return pending!;
    };
    const approve = { approved: true, reviewerId: "op" } as const;

    // Another process holds the claim in the shared store: this one waits for its completed record and never runs the target.
    const store = new InMemoryThreadStore();
    let runs = 0;
    const appA = makeApp(store, async () => `ran-${++runs}`);
    const pendingA = await pendingOf();
    const session = `__omega_handoff_resume__:${pendingA.id}`;
    await store.append(session, [{ role: "system", content: JSON.stringify({ handoffId: pendingA.id, status: "claimed", token: "other-process" }) }]);
    setTimeout(() => {
      void store.append(session, [{ role: "system", content: JSON.stringify({ handoffId: pendingA.id, status: "completed", token: "other-process", result: { content: "from-other-process" } }) }]);
    }, 300);
    const waited = await appA.resumeHandoff(pendingA as never, approve, { handoffPendingKey: key });
    expect(waited.content).toBe("from-other-process");
    expect(runs).toBe(0);

    // The other process failed and released its claim: this one claims and runs exactly once.
    const pendingB = await pendingOf();
    const sessionB = `__omega_handoff_resume__:${pendingB.id}`;
    await store.append(sessionB, [
      { role: "system", content: JSON.stringify({ handoffId: pendingB.id, status: "claimed", token: "crashed" }) },
      { role: "system", content: JSON.stringify({ handoffId: pendingB.id, status: "released", token: "crashed" }) }
    ]);
    expect((await appA.resumeHandoff(pendingB as never, approve, { handoffPendingKey: key })).content).toBe("ran-1");
    expect((await makeApp(store, async () => "second-process-ran").resumeHandoff(pendingB as never, approve, { handoffPendingKey: key })).content).toBe("ran-1");
    expect(runs).toBe(1);

    // Another resumer claims just before this one and releases just after: this claim is spent, so it claims again and runs.
    const releasing = new InMemoryThreadStore();
    let raced = false;
    const racing: ThreadStore = {
      load: (sessionId, options) => releasing.load(sessionId, options),
      async append(sessionId, messages) {
        const claim = JSON.parse(String(messages[0]?.content)) as { handoffId: string; status: string };
        const other = (status: string) => ({ role: "system" as const, content: JSON.stringify({ handoffId: claim.handoffId, status, token: "other" }) });
        if (raced || claim.status !== "claimed") return releasing.append(sessionId, messages);
        raced = true;
        await releasing.append(sessionId, [other("claimed"), ...messages, other("released")]);
      }
    };
    let racingRuns = 0;
    const pendingR = await pendingOf();
    expect((await makeApp(racing, async () => `racing-${++racingRuns}`).resumeHandoff(pendingR as never, approve, { handoffPendingKey: key })).content).toBe("racing-1");
    expect(racingRuns).toBe(1);
    expect(raced).toBe(true);

    // A store that cannot be read refuses the resume (fail closed) without running the target.
    let brokenRuns = 0;
    const broken: ThreadStore = { async load() { throw new Error("store down"); }, async append() { throw new Error("store down"); } };
    const brokenApp = makeApp(broken, async () => `broken-${++brokenRuns}`);
    const pendingC = await pendingOf();
    await expect(brokenApp.resumeHandoff(pendingC as never, approve, { handoffPendingKey: key })).rejects.toThrow("store down");
    expect(brokenRuns).toBe(0);

    // A failed resume is not cached: the next delivery in the same process runs again and succeeds.
    let flakyRuns = 0;
    const flakyApp = makeApp(undefined, async () => {
      flakyRuns += 1;
      if (flakyRuns === 1) throw new Error("transient model failure");
      return "recovered";
    });
    const pendingD = await pendingOf();
    const firstTry = await flakyApp.resumeHandoff(pendingD as never, approve, { handoffPendingKey: key }).then((out) => out, (error: unknown) => error);
    const secondTry = await flakyApp.resumeHandoff(pendingD as never, approve, { handoffPendingKey: key }).then((out) => out, (error: unknown) => error);
    expect(flakyRuns).toBeGreaterThanOrEqual(2);
    expect((secondTry as { content?: unknown }).content).toBe("recovered");
    expect(firstTry).not.toBe(secondTry);
  });

  it("spreads default model-retry waves across backoff windows and jitters Retry-After", async () => {
    const retry3Delays: number[] = [];
    const retryAfterDelays: number[] = [];

    for (let i = 0; i < 1_000; i += 1) {
      const delays: number[] = [];
      const err = Object.assign(new Error("rate limited"), { status: 429, replaySafe: true });
      const p = createRetryingModelProvider(
        { id: "mock", supports: ["text"], async generate() { throw err; } },
        { sleep: async (ms) => { delays.push(ms); } }
      );
      await expect(p.generate(REQ)).rejects.toBe(err);
      expect(delays).toHaveLength(3);
      retry3Delays.push(delays[2]!);
    }

    // 3rd retry cap = 2,000ms: no 50ms bucket holds > 5% (50) of the 1,000-agent wave.
    const buckets = new Map<number, number>();
    for (const d of retry3Delays) {
      const b = Math.floor(d / 50);
      buckets.set(b, (buckets.get(b) ?? 0) + 1);
    }
    const maxBucket = Math.max(...buckets.values());
    expect(maxBucket).toBeLessThanOrEqual(50);

    for (let i = 0; i < 50; i += 1) {
      const delays: number[] = [];
      const err = Object.assign(new Error("rate limited"), { status: 429, replaySafe: true, retryAfterMs: 2_000 });
      const p = createRetryingModelProvider(
        { id: "mock", supports: ["text"], async generate() { throw err; } },
        { maxRetries: 1, sleep: async (ms) => { delays.push(ms); } }
      );
      await expect(p.generate(REQ)).rejects.toBe(err);
      retryAfterDelays.push(delays[0]!);
    }
    expect(Math.min(...retryAfterDelays)).toBeGreaterThanOrEqual(2_000);
    expect(Math.max(...retryAfterDelays)).toBeLessThanOrEqual(3_000);
    expect(new Set(retryAfterDelays).size).toBeGreaterThan(10);
  }, 30_000);

  it("persists DurableProcessKernel Postgres mutations via O(1) incremental delta upserts", () => {
    const executedSql: string[] = [];
    const mockClient: AgentProcessKernelPostgresQueryClient = {
      query(sql: string) {
        executedSql.push(sql);
        return [];
      }
    };
    const store = createAgentProcessKernelPostgresSnapshotStore({
      connectionString: "postgres://unused",
      client: mockClient
    });
    const inner = createAgentProcessKernel();
    const durable = createDurableProcessKernel(inner, store);

    for (let i = 0; i < 50; i += 1) {
      durable.spawn({ kind: "agent", identity: { role: "worker" }, ref: { agentId: `agent-${i}` } });
    }
    const sqlAt50 = executedSql[executedSql.length - 1]!;
    const insertsAt50 = (sqlAt50.match(/INSERT INTO/g) ?? []).length;

    for (let i = 50; i < 200; i += 1) {
      durable.spawn({ kind: "agent", identity: { role: "worker" }, ref: { agentId: `agent-${i}` } });
    }
    const sqlAt200 = executedSql[executedSql.length - 1]!;
    const insertsAt200 = (sqlAt200.match(/INSERT INTO/g) ?? []).length;

    expect(sqlAt200).not.toContain('DELETE FROM "public"."omega_agent_process_events_current";');
    expect(sqlAt200).not.toContain('DELETE FROM "public"."omega_agent_processes_current";');
    expect(sqlAt200).toContain("ON CONFLICT (process_id) DO UPDATE");
    expect(insertsAt200).toBe(insertsAt50);
    expect(insertsAt200).toBeLessThanOrEqual(4);
  });

  it("drives >300 ops/s over a persistent pooled worker connection in psql-bridge without spawning psql", async () => {
    clearLibpqEnv();
    const pgServer = await startExternalMockPgServer();
    try {
      const conn = `postgresql://bench:secret@127.0.0.1:${pgServer.port}/bench`;
      expect(runPsqlStatement({ command: "psql", connectionString: conn, statement: "SELECT 1" }).trim()).toBe("[]");

      const ops = 400;
      const started = performance.now();
      let maxOpMs = 0;
      for (let i = 0; i < ops; i += 1) {
        const t0 = performance.now();
        const out = runPsqlStatement({ command: "psql", connectionString: conn, statement: "SELECT 1" });
        const dt = performance.now() - t0;
        if (dt > maxOpMs) maxOpMs = dt;
        expect(out.trim()).toBe("[]");
      }
      const elapsedSec = (performance.now() - started) / 1000;
      const opsPerSec = ops / elapsedSec;

      const asyncOut = await runPostgresStatementAsync({ command: "psql", connectionString: conn, statement: "SELECT 1" });
      expect(asyncOut.trim()).toBe("[]");

      const stats = await pgServer.getStats();
      expect(stats.connections).toBe(1);
      expect(stats.queries).toBe(ops + 2);
      expect(opsPerSec).toBeGreaterThan(300);
      expect(maxOpMs).toBeLessThan(25);
    } finally {
      closePostgresBridgePools();
      await pgServer.close();
    }
  }, 15_000);

  it("psql-bridge leaves libpq-only settings to psql and fails sslmode=require without SSL, as libpq does", async () => {
    clearLibpqEnv();
    vi.stubEnv("PATH", ""); // psql cannot start here, so every fallback to it shows as ENOENT
    const pgServer = await startExternalMockPgServer();
    try {
      const base = `postgresql://bench:secret@127.0.0.1:${pgServer.port}`;
      const run = (connectionString: string) => () => runPsqlStatement({ command: "psql", connectionString, statement: "SELECT 1" });
      expect(run(`${base}/required?sslmode=require`)).toThrow(/SSL was required/);
      expect(run(`${base}/verified?sslmode=verify-full`)).toThrow(/ENOENT/);
      expect(run(`postgresql://bench@127.0.0.1:${pgServer.port}/pgpass`)).toThrow(/ENOENT/);
      expect(run(`${base}/params?application_name=omega`)).toThrow(/ENOENT/);
      vi.stubEnv("PGSSLMODE", "verify-full");
      expect(run(`${base}/env-sslmode`)).toThrow(/ENOENT/);
      // Only the sslmode=require connection reached the server over the built-in client.
      expect((await pgServer.getStats()).connections).toBe(1);
    } finally {
      closePostgresBridgePools();
      await pgServer.close();
    }
  }, 15_000);

  it("an awaited TrajectClient call keeps a short-lived process alive; only background batches unref their socket", async () => {
    let requests = 0;
    const server = createServer((req, res) => {
      requests += 1;
      req.resume();
      req.on("end", () => {
        // The first (background) request answers at once, the awaited one after 800 ms.
        setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ upserted: 1 })), requests === 1 ? 0 : 800);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const script = [
      'import { TrajectClient } from "./src/trajectdb-client.ts";',
      "const client = new TrajectClient({ baseUrl: process.env.TRAJECT_URL, maxRetries: 0 });",
      'const score = { trace_id: "t", span_id: "s", name: "n", value: 1 };',
      'const batch = Object.defineProperty([score], Symbol.for("omega.trajectdb.backgroundBatch"), { value: true });',
      "const hold = setInterval(() => {}, 1000);",
      "await client.putScores(batch);",
      "clearInterval(hold);",
      "const reply = await client.putScores([score]);",
      'console.log("REPLY " + JSON.stringify(reply));',
      "client.close();"
    ].join("\n");
    try {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, TRAJECT_URL: baseUrl },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      expect({ code, stdout: stdout.trim(), stderr: stderr.trim() }).toEqual({ code: 0, stdout: 'REPLY {"upserted":1}', stderr: "" });
      expect(requests).toBe(2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});
