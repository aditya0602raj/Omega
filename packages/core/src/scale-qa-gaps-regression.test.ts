import { mkdtemp, rm, stat, appendFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryMemoryStore } from "@omega/memory/stores";
import { FileAgentMailboxStore, createAgentMailboxSession } from "./agent-mailbox.js";
import { createAgentEndpoint, createContextLease } from "./agent-communication.js";
import {
  InMemoryOmegaDurableTaskJournalStore,
  FileOmegaDurableTaskJournalStore,
} from "./durable-task-journal-store.js";
import {
  InMemoryOmegaDurableTaskMemoryRollbackBundleStore,
  applyOmegaDurableTaskMemoryWriteStep,
  compensateOmegaDurableTaskEpoch,
  createOmegaDurableTaskMemoryWriteCompensator,
} from "./durable-task.js";
import { defineHarness } from "./harness-os-sdk.js";
import {
  claimWaitingWorkflowRun,
  workflowRunClaimIsExpired,
  workflowRunHasActiveClaim,
  startWorkflowRunClaimHeartbeat,
} from "./workflow-run-claim.js";
import { createWorkflowCheckpointer } from "./workflow-thread-checkpointer.js";
import { FileWorkflowRunStore, InMemoryWorkflowRunStore } from "./workflow-runs.js";
import { SqliteWorkflowRunStore } from "./sqlite.js";
import { PostgresWorkflowRunStore } from "./postgres-workflow-run-store.js";
import { createOmega, EchoModelProvider, tool } from "./index.js";
import type { AgentWorkflow } from "./workflow.js";

const tmpDirs: string[] = [];
async function makeTmp(prefix: string): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await rm(d, { recursive: true, force: true });
  }
});

describe("Core scale QA-gap regressions", () => {
  it("agent mailbox compacts journal, uses session_touch deltas, and tolerates trailing partial lines", async () => {
    const dir = await makeTmp("omega-mbox-gap-");
    const file = path.join(dir, "mailbox.json");
    const store = new FileAgentMailboxStore(file);
    const hub = createAgentEndpoint({
      id: "agent:hub",
      kind: "agent",
      agentId: "hub",
      name: "Hub",
    });
    const workers = Array.from({ length: 50 }, (_, i) =>
      createAgentEndpoint({
        id: `agent:w-${i}`,
        kind: "subagent",
        agentId: `w-${i}`,
        name: `Worker ${i}`,
      }),
    );
    const session = createAgentMailboxSession({
      id: "sess-compact",
      objective: "Compaction scale test",
      createdAt: "2026-06-01T10:00:00.000Z",
      conversationId: "conv-compact",
      participants: [
        { endpoint: hub, role: "coordinator", required: true },
        ...workers.map((w) => ({ endpoint: w, role: "worker" as const })),
      ],
      policy: { requireAcknowledgement: true, defaultClaimLeaseMs: 60_000 },
    });
    await store.saveSession(session);

    for (let i = 0; i < 120; i += 1) {
      const sender = workers[i % 50]!;
      const d = await store.appendDelivery({
        id: `del-${i}`,
        sessionId: session.id,
        createdAt: "2026-06-01T10:01:00.000Z",
        message: {
          id: `msg-${i}`,
          conversationId: "conv-compact",
          from: sender,
          to: hub,
          intent: "delegation",
          priority: "normal",
          confidentiality: "internal",
          content: `msg-${i}`,
          timestamp: "2026-06-01T10:01:00.000Z",
        },
        requiresAck: true,
      });
      const claimed = await store.claimNextDelivery(
        { sessionId: session.id, recipientId: hub.id },
        hub,
      );
      expect(claimed?.id).toBe(d.id);
      await store.acknowledgeDelivery(d.id, {
        by: hub,
        status: "handled",
        at: "2026-06-01T10:02:00.000Z",
      });
    }

    const jStat = await stat(`${file}.journal.jsonl`);
    expect(jStat.size).toBeLessThan(128 * 1024);

    await appendFile(`${file}.journal.jsonl`, '{"op":"session_touch","sessionId":"sess', "utf8");
    const fresh = new FileAgentMailboxStore(file);
    const deliveries = await fresh.listDeliveries({ sessionId: session.id });
    expect(deliveries).toHaveLength(120);
    expect(deliveries.every((d) => d.status === "acknowledged")).toBe(true);
  });

  it("durable society restores closed assignments/commitments after all work completes and preserves work-id sequence", async () => {
    const rootDir = await makeTmp("omega-soc-reboot-");
    const CREW = {
      name: "crew",
      members: [{ name: "researcher" }, { name: "implementer" }],
    };

    const boot1 = await defineHarness({
      name: "define-society-all-done",
      rootDir,
      sandbox: "local",
    }).start();
    const s1 = boot1.defineSociety(CREW);
    const w1 = s1.assign({ description: "first task" });
    boot1.os.society("crew").startAssignment(w1.workItemId);
    s1.complete(w1.workItemId, { evidenceRefs: ["e1"] });
    const w2 = s1.assign({ description: "second task" });
    boot1.os.society("crew").startAssignment(w2.workItemId);
    s1.complete(w2.workItemId, { evidenceRefs: ["e2"] });
    expect([w1.workItemId, w2.workItemId]).toEqual(["crew-work-1", "crew-work-2"]);
    const beforeAssignments = boot1.os.society("crew").listAssignments();
    const beforeCommitments = boot1.os.society("crew").listCommitments();
    expect(beforeAssignments).toHaveLength(2);
    expect(beforeCommitments).toHaveLength(2);
    await boot1.stop();

    // Reboot with ZERO open work remaining
    const boot2 = await defineHarness({
      name: "define-society-all-done",
      rootDir,
      sandbox: "local",
    }).start();
    const s2 = boot2.defineSociety(CREW);
    const afterAssignments = boot2.os.society("crew").listAssignments();
    const afterCommitments = boot2.os.society("crew").listCommitments();
    expect(afterAssignments).toHaveLength(2);
    expect(afterCommitments).toHaveLength(2);
    expect(afterAssignments.map((a) => [a.workItem.id, a.status])).toEqual(
      beforeAssignments.map((a) => [a.workItem.id, a.status]),
    );
    const w3 = s2.assign({ description: "third task" });
    expect(w3.workItemId).toBe("crew-work-3");
    await boot2.stop();
  });

  it("durable memory_write consolidation path is record-scoped, preserves other writers, and never leaks cross-tenant records", async () => {
    const memory = new InMemoryMemoryStore();
    const seedA = await memory.put({
      scope: "org",
      orgId: "org-a",
      kind: "semantic",
      tags: ["seed"],
      content: "org-a confidential record",
      importance: 0.9,
    });
    const journalA = new InMemoryOmegaDurableTaskJournalStore();
    const journalB = new InMemoryOmegaDurableTaskJournalStore();
    const rollbackStore = new InMemoryOmegaDurableTaskMemoryRollbackBundleStore();
    const leaseA = createContextLease({
      id: "lease-con-a",
      issuer: { id: "lead", kind: "agent", name: "lead" },
      holder: { id: "agent-a", agentId: "agent-a", kind: "agent", name: "agent-a" },
      purpose: "write org-a fact",
      refs: [{ kind: "memory", id: seedA.id }],
      permissions: ["read", "write_back"],
      scope: "org",
      createdAt: "2026-12-13T09:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    const leaseB = createContextLease({
      id: "lease-con-b",
      issuer: { id: "lead", kind: "agent", name: "lead" },
      holder: { id: "agent-b", agentId: "agent-b", kind: "agent", name: "agent-b" },
      purpose: "write org-b fact",
      refs: [{ kind: "memory", id: seedA.id }],
      permissions: ["read", "write_back"],
      scope: "org",
      createdAt: "2026-12-13T09:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
    });

    const r1 = await applyOmegaDurableTaskMemoryWriteStep({
      memory,
      journal: journalA,
      rollbackStore,
      lease: leaseA,
      taskId: "task-a",
      epochId: "epoch-a",
      stepId: "step-a",
      actorAgentId: "agent-a",
      at: "2026-12-13T10:00:00.000Z",
      record: {
        scope: "org",
        orgId: "org-a",
        kind: "semantic",
        tags: [],
        content: "agent-a durable write",
        importance: 0.8,
      },
      consolidation: { enabled: true },
    });
    expect(r1.status).toBe("succeeded");

    const r2 = await applyOmegaDurableTaskMemoryWriteStep({
      memory,
      journal: journalB,
      rollbackStore,
      lease: leaseB,
      taskId: "task-b",
      epochId: "epoch-b",
      stepId: "step-b",
      actorAgentId: "agent-b",
      at: "2026-12-13T10:01:00.000Z",
      record: {
        scope: "org",
        orgId: "org-b",
        kind: "semantic",
        tags: [],
        content: "agent-b durable write",
        importance: 0.8,
      },
      consolidation: { enabled: true },
    });
    expect(r2.status).toBe("succeeded");
    expect(r2.rollbackBundle?.records).toEqual([]);

    await compensateOmegaDurableTaskEpoch({
      taskId: "task-a",
      epochId: "epoch-a",
      journal: journalA,
      compensate: createOmegaDurableTaskMemoryWriteCompensator({ memory, rollbackStore }),
    });
    const remaining = await memory.list();
    expect(remaining.map((r) => r.content).sort()).toEqual([
      "agent-b durable write",
      "org-a confidential record",
    ]);
  });

  it("workflow claim untimed callers do not silently expire and heartbeat protects slow checkpointer resumes", async () => {
    const store = new InMemoryWorkflowRunStore();
    const waitWf: AgentWorkflow = {
      id: "hb-wf",
      name: "HB",
      entryNodeIds: ["in"],
      outputNodeId: "out",
      nodes: [
        { id: "in", kind: "input" },
        { id: "w", kind: "wait", config: { resumeKey: "ans" } },
        { id: "out", kind: "output" },
      ],
      edges: [
        { id: "e1", source: "in", target: "w" },
        { id: "e2", source: "w", target: "out" },
      ],
    };
    const app = createOmega({ providers: [new EchoModelProvider()] });
    const cp = createWorkflowCheckpointer({ store, claimLeaseMs: 80 });
    await app.runWorkflow(waitWf, { input: "hi" }, { threadId: "t-hb", checkpointer: cp });
    const runs = await store.list("waiting");
    expect(runs).toHaveLength(1);
    const runId = runs[0]!.id;

    const untimed = await claimWaitingWorkflowRun(store, runId, {
      source: "omega-studio-decision-update",
      now: () => 1_000_000,
    });
    expect(workflowRunClaimIsExpired(untimed.record, 1_000_000 + 600_000)).toBe(false);
    expect(workflowRunHasActiveClaim(untimed.record, 1_000_000 + 600_000)).toBe(true);

    const store2 = new InMemoryWorkflowRunStore();
    const cp2 = createWorkflowCheckpointer({ store: store2, claimLeaseMs: 90 });
    await app.runWorkflow(waitWf, { input: "hi" }, { threadId: "t-hb-2", checkpointer: cp2 });
    const run2 = (await store2.list("waiting"))[0]!;
    const timed = await claimWaitingWorkflowRun(store2, run2.id, {
      source: "workflow-checkpointer",
      leaseMs: 90,
    });
    const stop = startWorkflowRunClaimHeartbeat(store2, run2.id, timed.claimId, 90);
    try {
      await new Promise((r) => setTimeout(r, 210));
      const latest = await store2.get(run2.id);
      expect(workflowRunHasActiveClaim(latest, Date.now(), 90)).toBe(true);
    } finally {
      stop();
    }
  });

  it("file durable task journal automatically prunes/compacts finished records without manual prune()", async () => {
    const dir = await makeTmp("omega-journal-auto-");
    const jPath = path.join(dir, "journal.json");
    const store = new FileOmegaDurableTaskJournalStore(jPath, {
      maxTerminalRecords: 40,
      autoCompactDeadLines: 20,
    });
    for (let i = 0; i < 120; i += 1) {
      await store.save({
        taskId: `run-${i}`,
        epochId: "e1",
        stepId: "s1",
        idempotencyKey: `key-${i}`,
        stepKind: "activity",
        status: "started",
      });
      await store.save({
        taskId: `run-${i}`,
        epochId: "e1",
        stepId: "s1",
        idempotencyKey: `key-${i}`,
        stepKind: "activity",
        status: "succeeded",
        result: { payload: "x".repeat(256) },
      });
    }
    const list = await store.list();
    expect(list.length).toBeLessThanOrEqual(40);
    const st = await stat(jPath);
    expect(st.size).toBeLessThan(40 * 1024);
  });

  it("SQLite and Postgres workflow stores implement O(1) incremental appendCheckpoint across 40 steps", async () => {
    const chunkTool = tool({
      name: "emit_chunk",
      description: "Emit a 2KB chunk",
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ chunk: "a".repeat(2048) }),
    });
    const makeLinear = (n: number): AgentWorkflow => {
      const nodes: AgentWorkflow["nodes"] = [{ id: "in", kind: "input" }];
      const edges: AgentWorkflow["edges"] = [];
      for (let i = 0; i < n; i += 1) {
        nodes.push({ id: `n${i}`, kind: "tool", config: { tool: "emit_chunk" } });
        edges.push({ id: `e${i}`, source: i === 0 ? "in" : `n${i - 1}`, target: `n${i}` });
      }
      nodes.push({ id: "out", kind: "output" });
      edges.push({ id: `e_out`, source: `n${n - 1}`, target: "out" });
      return {
        id: `lin-${n}`,
        name: `Lin ${n}`,
        entryNodeIds: ["in"],
        outputNodeId: "out",
        nodes,
        edges,
      };
    };

    const app = createOmega({ providers: [new EchoModelProvider()], tools: [chunkTool] });

    const sqliteStore = await SqliteWorkflowRunStore.open(":memory:");
    try {
      const cp = createWorkflowCheckpointer({ store: sqliteStore });
      const res = await app.runWorkflow(
        makeLinear(20),
        { input: "go" },
        { threadId: "sq-lin", checkpointer: cp },
      );
      expect(res.status).toBe("succeeded");
      const loaded = await sqliteStore.get(res.id);
      expect(loaded?.status).toBe("succeeded");
      expect(loaded?.run.checkpoints.length).toBeGreaterThan(0);
    } finally {
      sqliteStore.close();
    }

    const runTable = new Map<
      string,
      { id: string; status: string; created_at: string; record: unknown }
    >();
    const cpTable = new Map<
      string,
      Array<{ seq: number; checkpoint_id: string; payload: unknown }>
    >();
    const paramBytes: number[] = [];
    const mockClient = {
      async query(text: string, values?: readonly unknown[]) {
        if (text.startsWith("INSERT INTO") && text.includes("_checkpoints")) {
          const [runId, seq, cpId, payloadStr] = values as [string, number, string, string];
          paramBytes.push(Buffer.byteLength(payloadStr, "utf8"));
          const arr = cpTable.get(runId) ?? [];
          arr.push({ seq, checkpoint_id: cpId, payload: JSON.parse(payloadStr) });
          cpTable.set(runId, arr);
          return { rows: [] };
        }
        if (text.startsWith("DELETE FROM") && text.includes("_checkpoints")) {
          cpTable.delete(String(values?.[0]));
          return { rows: [] };
        }
        if (text.startsWith("SELECT COALESCE(MAX(seq)")) {
          const arr = cpTable.get(String(values?.[0])) ?? [];
          const maxSeq = arr.reduce((m, r) => Math.max(m, r.seq), 0);
          return { rows: [{ max_seq: maxSeq }] };
        }
        if (text.startsWith("SELECT payload FROM")) {
          const arr = cpTable.get(String(values?.[0])) ?? [];
          return { rows: arr.map((r) => ({ payload: r.payload })) };
        }
        if (text.startsWith("INSERT INTO")) {
          const [id, status, created_at, recStr] = values as [string, string, string, string];
          runTable.set(id, { id, status, created_at, record: JSON.parse(recStr) });
          return { rows: [] };
        }
        if (text.startsWith("UPDATE")) {
          const [id, status] = values as [string, string];
          const row = runTable.get(id);
          if (row) row.status = status;
          return { rows: [] };
        }
        if (text.startsWith("SELECT record FROM")) {
          const row = runTable.get(String(values?.[0]));
          return { rows: row ? [{ record: row.record }] : [] };
        }
        return { rows: [] };
      },
    };
    const pgStore = new PostgresWorkflowRunStore({ client: mockClient });
    const cpPg = createWorkflowCheckpointer({ store: pgStore });
    await app.runWorkflow(
      makeLinear(10),
      { input: "go" },
      { threadId: "pg-10", checkpointer: cpPg },
    );
    const avg10 = paramBytes.reduce((a, b) => a + b, 0) / Math.max(1, paramBytes.length);
    paramBytes.length = 0;
    await app.runWorkflow(
      makeLinear(40),
      { input: "go" },
      { threadId: "pg-40", checkpointer: cpPg },
    );
    const total40 = paramBytes.reduce((a, b) => a + b, 0);
    const avg40 = total40 / Math.max(1, paramBytes.length);
    expect(avg40).toBeLessThan(avg10 * 2);
    expect(total40).toBeLessThan(10 * 1024 * 1024);
  });

  it("encrypted FileWorkflowRunStore round-trips incremental checkpoints without silent data loss", async () => {
    const dir = await makeTmp("omega-enc-cp-");
    const storePath = path.join(dir, "runs.json");
    const keyPath = path.join(dir, "store.key");
    const prevEnc = process.env.OMEGA_ENCRYPT_STORES;
    const prevKey = process.env.OMEGA_STORE_KEY_FILE;
    process.env.OMEGA_ENCRYPT_STORES = "1";
    process.env.OMEGA_STORE_KEY_FILE = keyPath;
    try {
      const pingTool = tool({
        name: "ping",
        description: "ping",
        inputSchema: { type: "object", properties: {} },
        execute: async () => ({ secret: "ok" }),
      });
      const store = new FileWorkflowRunStore(storePath);
      const cp = createWorkflowCheckpointer({ store });
      const wf: AgentWorkflow = {
        id: "enc-wf",
        name: "Enc",
        entryNodeIds: ["in"],
        outputNodeId: "out",
        nodes: [
          { id: "in", kind: "input" },
          { id: "s1", kind: "tool", config: { tool: "ping" } },
          { id: "out", kind: "output" },
        ],
        edges: [
          { id: "e1", source: "in", target: "s1" },
          { id: "e2", source: "s1", target: "out" },
        ],
      };
      const app = createOmega({ providers: [new EchoModelProvider()], tools: [pingTool] });
      const run = await app.runWorkflow(
        wf,
        { input: "hello" },
        { threadId: "enc-t", checkpointer: cp },
      );
      const store2 = new FileWorkflowRunStore(storePath);
      const loaded = await store2.get(run.id);
      expect(loaded?.id).toBe(run.id);
      expect(loaded?.run.checkpoints.length).toBeGreaterThan(0);
    } finally {
      if (prevEnc === undefined) delete process.env.OMEGA_ENCRYPT_STORES;
      else process.env.OMEGA_ENCRYPT_STORES = prevEnc;
      if (prevKey === undefined) delete process.env.OMEGA_STORE_KEY_FILE;
      else process.env.OMEGA_STORE_KEY_FILE = prevKey;
    }
  });
});
