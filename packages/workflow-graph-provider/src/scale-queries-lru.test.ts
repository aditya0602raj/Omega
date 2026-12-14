import { describe, expect, it, vi } from "vitest";
import {
  EchoModelProvider,
  InMemoryWorkflowRunStore,
  OmegaRuntime,
  ProviderRegistry,
  expireDueWorkflowRuns,
  expireWorkflowRunWaits,
  type AgentWorkflow
} from "@omega/core";
import { createOmegaGraphWorkflowRuntimeHandler } from "./index.js";

const approvalWorkflow: AgentWorkflow = {
  id: "scale-approval-wf",
  name: "Scale Approval Workflow",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    { id: "gate", kind: "approval", config: { approvalId: "deploy", prompt: "Approve?" } },
    { id: "final", kind: "output" }
  ],
  edges: [
    { id: "e1", source: "input", target: "gate" },
    { id: "e2", source: "gate", target: "final" }
  ]
};

const fastWorkflow: AgentWorkflow = {
  id: "scale-fast-wf",
  name: "Scale Fast Workflow",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    { id: "final", kind: "output" }
  ],
  edges: [{ id: "e1", source: "input", target: "final" }]
};

function makeRuntime(): OmegaRuntime {
  const providers = new ProviderRegistry();
  providers.register(new EchoModelProvider());
  return new OmegaRuntime({ providers });
}

describe("workflow-graph-provider — indexed lookups, bounded LRU cache, and lightweight expiry sweep", () => {
  it("resolves approve and resume via indexed findByMetadata without calling workflowStore.list() across 5,000 runs", async () => {
    const store = new InMemoryWorkflowRunStore();
    const handler = createOmegaGraphWorkflowRuntimeHandler({
      workflow: approvalWorkflow,
      runtime: makeRuntime(),
      workflowStore: store,
      maxCachedRuns: 8
    });

    // Seed 5,000 unrelated stored runs
    const baseRun = {
      id: "seed-0",
      workflowId: fastWorkflow.id,
      traceId: "tr-seed",
      status: "succeeded" as const,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      supersteps: 1,
      output: "ok",
      steps: [],
      checkpoints: []
    };
    for (let i = 0; i < 5_000; i += 1) {
      await store.save({
        workflow: fastWorkflow,
        input: { input: "x" },
        run: { ...baseRun, id: `seed-${i}` },
        metadata: { conversationId: `conv-seed-${i}`, adapterInvocationId: `inv-seed-${i}` }
      });
    }

    // Start one waiting run
    const started = await handler({
      id: "inv-target-1",
      operation: "workflow_run",
      conversationId: "conv-target-1",
      input: "deploy v2"
    });
    expect(started.status).toBe("waiting");

    // Spy on store.list() — approve and resume must NOT call list()
    const listSpy = vi.spyOn(store, "list");

    const approved = await handler.approve({
      invocationId: "inv-target-1",
      approvalId: "deploy",
      approved: true,
      approver: "ops"
    });
    expect(approved.approved).toBe(true);

    const resumed = await handler({
      id: "inv-target-2",
      operation: "workflow_resume",
      conversationId: "conv-target-1",
      input: "deploy v2",
      metadata: { resumeFromInvocationId: "inv-target-1" }
    });
    if (resumed.status !== "succeeded") throw new Error("resumed failed: " + JSON.stringify(resumed)); expect(resumed.status).toBe("succeeded");
    expect(listSpy).not.toHaveBeenCalled();
  }, 30_000);

  it("evicts old in-memory runs under maxCachedRuns while still resuming evicted runs from the store", async () => {
    const store = new InMemoryWorkflowRunStore();
    const handler = createOmegaGraphWorkflowRuntimeHandler({
      workflow: approvalWorkflow,
      runtime: makeRuntime(),
      workflowStore: store,
      maxCachedRuns: 4
    });

    // Run 20 invocations so early ones are evicted from the 4-entry LRU cache
    for (let i = 0; i < 20; i += 1) {
      const res = await handler({
        id: `inv-lru-${i}`,
        operation: "workflow_run",
        conversationId: `conv-lru-${i}`,
        input: `job-${i}`
      });
      expect(res.status).toBe("waiting");
    }

    const listSpy = vi.spyOn(store, "list");
    // Approve and resume the very first (evicted) invocation via indexed store lookup
    await handler.approve({
      invocationId: "inv-lru-0",
      approvalId: "deploy",
      approved: true,
      approver: "ops"
    });
    const resumed = await handler({
      id: "inv-lru-0-resume",
      operation: "workflow_resume",
      conversationId: "conv-lru-0",
      input: "job-0",
      metadata: { resumeFromInvocationId: "inv-lru-0" }
    });
    if (resumed.status !== "succeeded") throw new Error("resumed failed: " + JSON.stringify(resumed)); expect(resumed.status).toBe("succeeded");
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("expiry sweep uses listWaitingExpiryCandidates without calling store.list('waiting')", async () => {
    const store = new InMemoryWorkflowRunStore();
    const listSpy = vi.spyOn(store, "list");
    const candidatesSpy = vi.spyOn(store, "listWaitingExpiryCandidates");

    await expireWorkflowRunWaits(store, new Date());
    await expireDueWorkflowRuns(store, async (rec) => rec.run, { at: new Date() });

    expect(candidatesSpy).toHaveBeenCalled();
    expect(listSpy).not.toHaveBeenCalled();
  });
});
