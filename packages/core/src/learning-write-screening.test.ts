/**
 * Write screening: the learning stores screen an item's content with the store write gate's default, and the memory
 * writes of `app.learnFromTrace` run the runtime's own `memoryWriteGate`. Synthetic fixtures only.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryMemoryStore, createMemoryWriteGate, type GuardDetector } from "@omega/memory";
import { agent, createOmega } from "./framework.js";
import { ContinualLearningEngine, FileLearningStore, InMemoryLearningStore } from "./learning.js";
import { SqliteLearningStore } from "./sqlite.js";

const SECRET = "AKIAIOSFODNN7EXAMPLE";
let tmp: string;
beforeEach(async () => { tmp = await mkdtemp(path.join(tmpdir(), "omega-learning-screen-")); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });

const item = (content: string) => ({ agentId: "a1", scope: "agent" as const, status: "candidate" as const, content, confidence: 0.7, evidenceCount: 1, tags: ["t"] });
const blocked = { code: "MEMORY_WRITE_BLOCKED" };

describe("learning stores screen capture and update", () => {
  it("InMemoryLearningStore refuses a secret, masks personal data, and writeGate: false stores as given", async () => {
    const store = new InMemoryLearningStore();
    await expect(store.capture(item(`key ${SECRET}`))).rejects.toMatchObject(blocked);
    expect(await store.list()).toEqual([]);
    expect((await store.capture(item("mail alice@example.com"))).content).toBe("mail [REDACTED:pii.email]");
    const kept = await store.capture(item("ok"));
    await expect(store.update({ ...kept, content: `key ${SECRET}` })).rejects.toMatchObject(blocked);
    expect((await new InMemoryLearningStore({ writeGate: false }).capture(item(`key ${SECRET}`))).content).toContain(SECRET);
  });
  it("FileLearningStore refuses a secret and leaves the file without it", async () => {
    const store = new FileLearningStore(path.join(tmp, "l.json"));
    await expect(store.capture(item(`key ${SECRET}`))).rejects.toMatchObject(blocked);
    expect(await store.list()).toEqual([]);
    expect((await new FileLearningStore(path.join(tmp, "o.json"), { writeGate: false }).capture(item(`key ${SECRET}`))).content).toContain(SECRET);
  });
  it("SqliteLearningStore refuses a secret", async () => {
    const store = await SqliteLearningStore.open(path.join(tmp, "l.db"));
    await expect(store.capture(item(`key ${SECRET}`))).rejects.toMatchObject(blocked);
    expect(await store.list()).toEqual([]);
    store.close();
  });
});

describe("app.learnFromTrace writes memory through the runtime's memoryWriteGate", () => {
  it("a runtime gate that blocks a marker keeps the promotion out of a store that does not screen", async () => {
    const marker: GuardDetector = {
      id: "secret.test-marker", class: "secret",
      scan: (text) => [...text.matchAll(/PROJECT-ORCHID/g)].map((m) => ({ detector: "secret.test-marker", class: "secret" as const, span: { start: m.index!, end: m.index! + m[0].length }, redactedPreview: "PROJ…" }))
    };
    const learner = agent({ id: "learner", name: "Learner", instructions: "Answer.", model: "echo", learning: { mode: "automatic" }, memory: false });
    const memory = new InMemoryMemoryStore({ writeGate: false });
    const app = createOmega({ agents: [learner], memory, memoryWriteGate: createMemoryWriteGate({ extraDetectors: [marker] }) });
    const event = { id: "evt-1", traceId: "trace-1", runId: "run-1", kind: "eval.case.finished" as const, timestamp: "2026-10-23T00:00:00.000Z", data: { passed: true, caseId: "deploy-PROJECT-ORCHID" } };
    const feedback = await app.learnFromTrace([event], { includePassedCases: true });
    expect(feedback.items).toHaveLength(1);
    expect(await memory.list()).toEqual([]);
  });
});

describe("a lesson the learning store refuses never fails the run or the capture", () => {
  it("app.learnFromTrace skips a lesson that holds a secret, and the default learning store holds none", async () => {
    const learner = agent({ id: "learner", name: "Learner", instructions: "Answer.", model: "echo", learning: { mode: "automatic" }, memory: false });
    const app = createOmega({ agents: [learner] });
    const event = { id: "evt-1", traceId: "trace-1", runId: "run-1", kind: "eval.case.finished" as const, timestamp: "2026-10-23T00:00:00.000Z", data: { passed: true, caseId: `deploy-${SECRET}` } };
    const feedback = await app.learnFromTrace([event], { includePassedCases: true });
    expect(feedback.items).toEqual([]);
    expect(JSON.stringify(await app.runtime.learning.list("learner"))).not.toContain(SECRET);
    expect(await app.runtime.memory.list()).toEqual([]);
  });
});

describe("learning stores screen tags, source, and metadata keys/values", () => {
  it("drops refused tags and source/metadata secrets and masks personal data on capture and update", async () => {
    const store = new InMemoryLearningStore();
    const captured = await store.capture({
      ...item("safe lesson content"),
      tags: ["safe-tag", `leak-${SECRET}`, "owner:alice@example.com"],
      metadata: {
        source: `caller-${SECRET}`,
        [`key-${SECRET}`]: "drop-me",
        "owner:bob@example.com": "contact carol@example.com",
        nested: { safe: "ok", secret: `tok-${SECRET}` },
        list: ["keep", `drop-${SECRET}`, "dave@example.com"]
      }
    });

    expect(captured.tags).toEqual(["safe-tag", "owner:[REDACTED:pii.email]"]);
    expect(captured.metadata?.source).toBeUndefined();
    expect(captured.metadata?.[`key-${SECRET}`]).toBeUndefined();
    expect(captured.metadata?.["owner:[REDACTED:pii.email]"]).toBe("contact [REDACTED:pii.email]");
    expect(captured.metadata?.nested).toEqual({ safe: "ok" });
    expect(captured.metadata?.list).toEqual(["keep", "[REDACTED:pii.email]"]);
    expect(JSON.stringify(captured)).not.toContain(SECRET);

    const updated = await store.update({
      ...captured,
      tags: [...captured.tags, `repeat-${SECRET}`, "eve@example.com"],
      metadata: { ...(captured.metadata ?? {}), source: "frank@example.com", extraSecret: `x-${SECRET}` }
    });
    expect(updated.tags).toEqual(["safe-tag", "owner:[REDACTED:pii.email]", "[REDACTED:pii.email]"]);
    expect(updated.metadata?.source).toBe("[REDACTED:pii.email]");
    expect(updated.metadata?.extraSecret).toBeUndefined();
    expect(JSON.stringify(updated)).not.toContain(SECRET);
  });

  it("ContinualLearningEngine.captureSignal screens signal source and tags before storing", async () => {
    const store = new InMemoryLearningStore();
    const engine = new ContinualLearningEngine({ store });
    const learner = agent({ id: "learner", name: "Learner", instructions: "Answer.", model: "echo", learning: { mode: "review" }, memory: false });
    const stored = await engine.captureSignal(learner, {
      kind: "tool_failure",
      content: "Retry with backoff after rate limit.",
      confidence: 0.9,
      source: `tool-${SECRET}`,
      tags: ["retry", `tag-${SECRET}`, "alice@example.com"]
    });
    expect(stored).toBeDefined();
    expect(stored?.tags).toEqual(["retry", "[REDACTED:pii.email]"]);
    expect(stored?.metadata?.source).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });
});

describe("learning stores drop error-derived trendGroupKey slugs at read time", () => {
  const legacyItems = [
    {
      id: "legacy-tool-err",
      agentId: "a1",
      scope: "agent" as const,
      status: "candidate" as const,
      content: "Repeated tool failure",
      confidence: 0.82,
      evidenceCount: 2,
      tags: ["trace-trend"],
      metadata: {
        trendGroupId: "trace_trend_group_1",
        trendGroupKey: "tool:fetch:auth-failed-bearer-akisecret-#",
        trendGroupLabel: "tool failure"
      },
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z"
    },
    {
      id: "legacy-eval-safe",
      agentId: "a1",
      scope: "agent" as const,
      status: "candidate" as const,
      content: "Repeated eval failure",
      confidence: 0.82,
      evidenceCount: 2,
      tags: ["trace-trend"],
      metadata: {
        trendGroupId: "trace_trend_group_2",
        trendGroupKey: "eval:suite-1:case-1",
        trendGroupLabel: "eval failure"
      },
      createdAt: "2026-12-01T00:00:01.000Z",
      updatedAt: "2026-12-01T00:00:01.000Z"
    }
  ];

  it("FileLearningStore drops error-derived trendGroupKey on read without mutating the file, keeping safe keys", async () => {
    const filePath = path.join(tmp, "legacy-learning.json");
    await writeFile(filePath, JSON.stringify(legacyItems, null, 2), "utf8");
    const store = new FileLearningStore(filePath);
    const listed = await store.list("a1");

    const toolItem = listed.find((entry) => entry.id === "legacy-tool-err");
    const evalItem = listed.find((entry) => entry.id === "legacy-eval-safe");
    expect(toolItem?.metadata?.trendGroupKey).toBeUndefined();
    expect(toolItem?.metadata?.trendGroupId).toBe("trace_trend_group_1");
    expect(evalItem?.metadata?.trendGroupKey).toBe("eval:suite-1:case-1");
    // Reversible read-time drop leaves the underlying file untouched.
    expect(await readFile(filePath, "utf8")).toContain("tool:fetch:auth-failed-bearer-akisecret-#");
  });

  it("InMemoryLearningStore and SqliteLearningStore drop error-derived trendGroupKey on read, keeping safe keys", async () => {
    const mem = new InMemoryLearningStore({ writeGate: false });
    await mem.capture({ ...item("wf err"), metadata: { trendGroupId: "g1", trendGroupKey: "workflow:wf-1:n-1:token-leak-#" } });
    await mem.capture({ ...item("contract err"), metadata: { trendGroupId: "g2", trendGroupKey: "contract:a1:failed" } });
    const memListed = await mem.list("a1");
    expect(memListed.find((e) => e.metadata?.trendGroupId === "g1")?.metadata?.trendGroupKey).toBeUndefined();
    expect(memListed.find((e) => e.metadata?.trendGroupId === "g2")?.metadata?.trendGroupKey).toBe("contract:a1:failed");

    const sqlite = await SqliteLearningStore.open(path.join(tmp, "legacy.db"), { writeGate: false });
    await sqlite.capture({ ...item("subagent err"), metadata: { trendGroupId: "g3", trendGroupKey: "subagent:subagent.failed:child-1:secret-err-#" } });
    await sqlite.capture({ ...item("sim err"), metadata: { trendGroupId: "g4", trendGroupKey: "simulation:scen-1:turn-1" } });
    const sqlListed = await sqlite.list("a1");
    expect(sqlListed.find((e) => e.metadata?.trendGroupId === "g3")?.metadata?.trendGroupKey).toBeUndefined();
    expect(sqlListed.find((e) => e.metadata?.trendGroupId === "g4")?.metadata?.trendGroupKey).toBe("simulation:scen-1:turn-1");
    sqlite.close();
  });
});
