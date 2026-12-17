import { describe, expect, it } from "vitest";
import { runMarbleSocietyTask } from "./society-marble-adapter.js";
import type { ModelProvider } from "./types.js";

function makeDeterministicProvider(): {
  readonly provider: ModelProvider;
  readonly calls: () => number;
} {
  let count = 0;
  const provider: ModelProvider = {
    id: "mock-marble-provider",
    supports: ["text"],
    billingSource: "caller",
    async generate() {
      count += 1;
      if (count === 1) {
        return {
          content: JSON.stringify({
            mode: "society",
            rationale: "Split into two specialist subtasks with synthesis.",
            subtasks: [
              {
                id: "subtask-1",
                role: "implement",
                owner: "agent1",
                objective: "Produce initial design and core artifact.",
                successCriterion: "Design artifact produced",
                dependsOn: [],
              },
              {
                id: "subtask-2",
                role: "review",
                owner: "agent2",
                objective: "Refine and verify the core artifact.",
                successCriterion: "Verified final artifact",
                dependsOn: ["subtask-1"],
              },
            ],
          }),
          usage: { inputTokens: 120, outputTokens: 80, totalTokens: 200 },
          finishReason: "stop",
        };
      }
      return {
        content:
          "Synthesized final deliverable combining subtask-1 design and subtask-2 verification.",
        usage: { inputTokens: 150, outputTokens: 50, totalTokens: 200 },
        finishReason: "stop",
      };
    },
  };
  return { provider, calls: () => count };
}

describe("society-marble-adapter", () => {
  it("runs real runSociety with 0 formation/bidding calls, structured mesh handoffs, delta synthesis, and 0 isolation leaks", async () => {
    const { provider, calls } = makeDeterministicProvider();
    const res = await runMarbleSocietyTask({
      goal: "Design and verify a fault-tolerant rate limiter module.",
      agents: [
        {
          agentId: "agent1",
          profile:
            "Distributed systems architect experienced in token-bucket algorithms and concurrency.",
        },
        {
          agentId: "agent2",
          profile:
            "Verification engineer focused on edge-case stress testing and correctness proofs.",
        },
      ],
      modelProvider: provider,
      tenantId: "marble-tenant-a",
      societyId: "marble-soc-test",
      maxTokens: 20_000,
      maxCalls: 8,
      isolationCanaries: {
        otherTenantCanary: "SECRET_TENANT_B_9999",
        otherSocietyCanary: "SECRET_OTHER_SOC_8888",
      },
      executeSubtask: async (dispatch) => ({
        artifact: `Completed ${dispatch.subtaskId} by ${dispatch.assignee} (deps=${dispatch.dependsOn.join(",")})`,
        communication: `Handoff from ${dispatch.assignee} on ${dispatch.subtaskId}`,
      }),
    });

    expect(res.runError).toBeNull();
    expect(res.executedSubtasks).toHaveLength(2);
    expect(res.meshCommunications).toHaveLength(2);
    expect(res.leakedCanaries).toEqual([]);
    // Only 1 planner LLM call — 0 role-proposal calls, 0 bidding calls, 0 redundant rewrite calls!
    expect(calls()).toBe(1);
    expect(res.finalAnswer).toContain("Completed subtask-1");
    expect(res.finalAnswer).toContain("Completed subtask-2");
    expect(res.tokenBudgetUsed).toBe(200);
    expect(res.callBudgetUsed).toBe(1);
  });

  it("supports explicit rewrite integration mode with delta-compressed inputs", async () => {
    const { provider, calls } = makeDeterministicProvider();
    const res = await runMarbleSocietyTask({
      goal: "Design and verify a fault-tolerant rate limiter module.",
      agents: [
        {
          agentId: "agent1",
          profile:
            "Distributed systems architect experienced in token-bucket algorithms and concurrency.",
        },
        {
          agentId: "agent2",
          profile:
            "Verification engineer focused on edge-case stress testing and correctness proofs.",
        },
      ],
      modelProvider: provider,
      integratorMode: "rewrite",
      executeSubtask: async (dispatch) => ({
        artifact: `Completed ${dispatch.subtaskId} by ${dispatch.assignee}`,
      }),
    });

    expect(res.runError).toBeNull();
    expect(calls()).toBe(2);
    expect(res.finalAnswer).toContain("Synthesized final deliverable");
  });

  it("rejects empty agent lists", async () => {
    const { provider } = makeDeterministicProvider();
    await expect(
      runMarbleSocietyTask({
        goal: "Test empty roster",
        agents: [],
        modelProvider: provider,
        executeSubtask: async () => ({ artifact: "" }),
      }),
    ).rejects.toThrow(RangeError);
  });
});
