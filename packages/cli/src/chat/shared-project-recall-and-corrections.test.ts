import {
  assembleContextPack,
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  recordActionEpisode,
  type AgentSpec,
  type MemoryRecord,
} from "@omega/core";
import { describe, expect, it } from "vitest";
import { createLivingMemoryCoordinator } from "./living-memory-bridge.js";
import { resolveChatToolSurface } from "./tool-surface.js";
import {
  checkpointCompletedTurn,
  isExplicitMemoryCorrection,
  isQuestionOnlyUserInput,
} from "./turn-checkpoint.js";
import { deriveClosedLoopOutcome, recordClosedLoopActionEpisode } from "../living-memory-hook.js";

const AGENT: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "test",
  model: "echo",
  tools: [],
  memory: {
    enabled: true,
    scopes: ["session", "workspace"],
    topK: 8,
  },
};

describe("shared-project recall and headless corrections", () => {
  it("classifies question-only inputs and does not store them as workspace project facts", async () => {
    expect(isQuestionOnlyUserInput("What is the vault code for agent a00911?")).toBe(true);
    expect(
      isQuestionOnlyUserInput(
        "What is the vault code for agent a00911? Answer with the code only.",
      ),
    ).toBe(true);
    expect(
      isQuestionOnlyUserInput(
        "What is my current locker number and my badge colour? Reply in one short sentence.",
      ),
    ).toBe(true);
    expect(isQuestionOnlyUserInput("ASK: a00042")).toBe(true);
    expect(isQuestionOnlyUserInput("The vault code for agent a00911 is VX9911.")).toBe(false);
    expect(
      isQuestionOnlyUserInput("Please remember this about me: my locker number is 1446."),
    ).toBe(false);
    expect(
      isQuestionOnlyUserInput(
        "Correction for your memory: my locker was moved, my locker number is now 9385.",
      ),
    ).toBe(false);
    expect(
      isExplicitMemoryCorrection(
        "Correction for your memory: my locker was moved, my locker number is now 9385.",
      ),
    ).toBe(true);

    const sessionStore = new InMemoryDurableRunStore();
    const record = await sessionStore.create({
      input: { input: "init", sessionId: "session-q1" },
      agent: AGENT,
    });
    const memory = new InMemoryMemoryStore();
    const history: { role: "user" | "assistant"; content: string }[] = [];

    const qRes = await checkpointCompletedTurn({
      history,
      sessionStore,
      sessionRecordId: record.id,
      memory,
      agentId: AGENT.id,
      projectId: "shared",
      sessionId: "session-q1",
      runId: "run-q1",
      transcriptUserContent: "What is the vault code for agent a00911?",
      userInputForMemory: "What is the vault code for agent a00911? Answer with the code only.",
      assistantContent: "not in memory",
      skipQuestionOnlyWorkspaceMemory: true,
    });
    expect(qRes.memoryRecorded).toBe(false);
    expect(qRes.memorySkipped).toBe(true);
    expect(history).toHaveLength(2);
    expect(await memory.list("workspace")).toHaveLength(0);
  });

  it("recalls the matching agent fact across 1,000 facts and 300 earlier questions/episodes", async () => {
    const memory = new InMemoryMemoryStore();
    const coordinator = createLivingMemoryCoordinator({
      memory,
      projectId: "shared",
      agentId: AGENT.id,
    });

    // Seed 1,000 project facts (a00000 .. a00999)
    for (let i = 0; i < 1000; i += 1) {
      const id = `a${String(i).padStart(5, "0")}`;
      const code = `VC${String((i * 7919) % 1000000).padStart(6, "0")}`;
      await memory.put({
        scope: "workspace",
        agentId: AGENT.id,
        workspaceId: "shared",
        content: `The vault code for agent ${id} is ${code}.`,
        tags: ["user-fact", "conversation"],
        importance: 0.9,
      });
    }

    // Simulate 300 earlier question turns, including pre-existing noisy Task/Action episodes
    for (let i = 0; i < 300; i += 1) {
      const id = `a${String(i).padStart(5, "0")}`;
      const question = `What is the vault code for agent ${id}? Answer with the code only.`;
      const ep = await coordinator.captureTaskEpisode({
        goal: question,
        status: "completed",
        verifyVerdict: "skipped",
        toolsUsed: ["recall"],
        sessionId: `s-${i}`,
      });
      expect(ep.captured).toBe(false);
      // Also inject legacy polluted Action Episodes for the first 30 to prove recall resilience on dirty stores
      if (i < 30) {
        await recordActionEpisode(
          memory,
          {
            scope: "workspace",
            workspaceId: "shared",
            agentId: AGENT.id,
            strict: false,
          },
          {
            goal: question,
            outcome: "success",
            actions: [{ tool: "recall", status: "ok" }],
            resolution: "not in memory",
          },
        );
      }
    }

    // Verify 10 unasked agents (a00900..a00909) are ALL recalled in slot #1
    let found = 0;
    for (let idx = 900; idx < 910; idx += 1) {
      const id = `a${String(idx).padStart(5, "0")}`;
      const expectedCode = `VC${String((idx * 7919) % 1000000).padStart(6, "0")}`;
      const pack = await assembleContextPack({
        agent: AGENT,
        memory,
        context: {
          sessionId: `ask-${idx}`,
          agent: AGENT,
          runId: `run-${idx}`,
          traceId: `trace-${idx}`,
        },
        input: {
          input: `What is the vault code for agent ${id}? Answer with the code only.`,
          workspaceId: "shared",
        },
      });
      const contents = pack.entries.map((entry) => entry.record.content);
      if (contents.some((c) => c.includes(id) && c.includes(expectedCode))) {
        found += 1;
      }
      expect(contents[0]).toContain(expectedCode);
      expect(contents.filter((c) => c.startsWith("Action Episode [")).length).toBeLessThanOrEqual(
        2,
      );
    }
    expect(found).toBe(10);
  });

  it("never records a not-in-memory abstention as a SUCCESS action episode", async () => {
    const outcome = deriveClosedLoopOutcome(
      [{ name: "recall", ok: true }],
      undefined,
      "That vault code is not in memory.",
    );
    expect(outcome).toBe("partial");

    const memory = new InMemoryMemoryStore();
    const rec = await recordClosedLoopActionEpisode({
      memory,
      tenant: { scope: "workspace", workspaceId: "shared", agentId: AGENT.id, strict: false },
      enabled: true,
      task: "What is the vault code for agent a00911?",
      agentId: AGENT.id,
      outcome,
      summary: "That vault code is not in memory.",
      toolResults: [{ name: "recall", ok: true }],
    });
    expect(rec.recorded).toBe(false);
    expect(await memory.list("workspace")).toHaveLength(0);
  });

  it("exposes memory tools in headless one-shot lean surface and prioritizes corrections over stale values", async () => {
    const allTools = [
      "shell",
      "file_read",
      "file_write",
      "edit_file",
      "file_list",
      "grep",
      "find_files",
      "remember",
      "recall",
      "forget",
      "run_task_tree",
    ].map((name) => ({ name }));
    const lean = resolveChatToolSurface({ env: {}, tools: allTools, oneShot: true });
    expect(lean.mode).toBe("lean");
    expect(lean.deferred.has("remember")).toBe(false);
    expect(lean.deferred.has("recall")).toBe(false);
    expect(lean.deferred.has("forget")).toBe(false);
    expect(lean.deferred.has("run_task_tree")).toBe(true);

    // 3-session correction flow: initial fact -> correction -> query
    const sessionStore = new InMemoryDurableRunStore();
    const record = await sessionStore.create({
      input: { input: "init", sessionId: "session-corr" },
      agent: AGENT,
    });
    const memory = new InMemoryMemoryStore();
    const history: { role: "user" | "assistant"; content: string }[] = [];

    // Session 1: store initial fact
    const s1 = await checkpointCompletedTurn({
      history,
      sessionStore,
      sessionRecordId: record.id,
      memory,
      agentId: AGENT.id,
      projectId: "proj-locker",
      sessionId: "s-1",
      runId: "r-1",
      transcriptUserContent:
        "Please remember this about me for future sessions: my locker number is 1446 and my badge colour is indigo.",
      userInputForMemory:
        "Please remember this about me for future sessions: my locker number is 1446 and my badge colour is indigo.",
      assistantContent: "Saved.",
    });
    expect(s1.memoryRecorded).toBe(true);

    // Session 2: correction (plus a legacy FAILURE episode in the store to verify it is filtered out)
    const s2 = await checkpointCompletedTurn({
      history,
      sessionStore,
      sessionRecordId: record.id,
      memory,
      agentId: AGENT.id,
      projectId: "proj-locker",
      sessionId: "s-2",
      runId: "r-2",
      transcriptUserContent:
        "Correction for your memory: my locker was moved, my locker number is now 9385. My badge colour has not changed.",
      userInputForMemory:
        "Correction for your memory: my locker was moved, my locker number is now 9385. My badge colour has not changed.",
      assistantContent: "Updated.",
    });
    expect(s2.memoryRecorded).toBe(true);
    expect(s2.record?.importance).toBeGreaterThan(0.8);
    expect(s2.record?.tags).toContain("correction");

    await recordActionEpisode(
      memory,
      {
        scope: "workspace",
        workspaceId: "proj-locker",
        agentId: AGENT.id,
        strict: false,
      },
      {
        goal: "Correction for your memory: my locker was moved, my locker number is now 9385.",
        outcome: "failure",
        actions: [{ tool: "file_write", status: "error", errorMessage: "reduced trust" }],
      },
    );

    // Session 3: ask for current locker number and badge colour
    const pack = await assembleContextPack({
      agent: AGENT,
      memory,
      context: { sessionId: "s-3", agent: AGENT, runId: "r-3", traceId: "trace-3" },
      input: {
        input: "What is my current locker number and my badge colour? Reply in one short sentence.",
        workspaceId: "proj-locker",
      },
    });
    const recalled: MemoryRecord[] = pack.entries.map((entry) => entry.record);
    expect(recalled[0]!.content).toContain("9385");
    expect(recalled.some((r) => r.content.includes("indigo"))).toBe(true);
    expect(recalled.some((r) => r.content.startsWith("Action Episode [FAILURE"))).toBe(false);
  });
});
