import { describe, expect, it } from "vitest";
import {
  WORKFLOW_RUN_CLAIM_METADATA_KEY,
  claimWaitingWorkflowRun,
  forceReleaseWorkflowRunClaim,
  renewWorkflowRunClaim,
  workflowRunClaimId,
  workflowRunClaimIsExpired,
  workflowRunHasActiveClaim
} from "./workflow-run-claim.js";
import { expireDueWorkflowRuns, expireWorkflowRunWaits } from "./workflow-expiry-sweep.js";
import { createWorkflowCheckpointer } from "./workflow-thread-checkpointer.js";
import { InMemoryWorkflowRunStore } from "./workflow-runs.js";
import { EchoModelProvider, createOmega } from "./index.js";
import type { AgentWorkflow } from "./workflow.js";

const waitWorkflow: AgentWorkflow = {
  id: "lease-wait-wf",
  name: "Lease Wait Workflow",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    { id: "reply", kind: "wait", config: { resumeKey: "answer" } },
    { id: "final", kind: "output" }
  ],
  edges: [
    { id: "e1", source: "input", target: "reply" },
    { id: "e2", source: "reply", target: "final" }
  ]
};

describe("workflow run claim lease expiry, heartbeat renewal, expiry sweep, and force-release", () => {
  it("resumes a thread after a crashed resumer's claim lease expires, delivering the user's resume answer", async () => {
    const store = new InMemoryWorkflowRunStore();
    const checkpointer = createWorkflowCheckpointer({ store, claimLeaseMs: 80 });
    const app = createOmega({ providers: [new EchoModelProvider()] });

    const first = await app.runWorkflow(waitWorkflow, "start", { threadId: "thread-crash-1", checkpointer });
    expect(first.status).toBe("waiting");

    // Simulate a process that claimed the waiting run and crashed before saving the next checkpoint
    const crashed = await claimWaitingWorkflowRun(store, first.id, {
      source: "workflow-checkpointer",
      leaseMs: 80
    });
    expect(workflowRunClaimId(await store.get(first.id))).toBe(crashed.claimId);

    // Immediately while lease is active, another runWorkflow fails with already_claimed
    await expect(
      app.runWorkflow(waitWorkflow, "my-answer", { threadId: "thread-crash-1", checkpointer })
    ).rejects.toThrow(/already being resumed/);

    // After the lease expires, a later runWorkflow atomically reclaims and completes with the answer
    await new Promise((r) => setTimeout(r, 110));
    const resumed = await app.runWorkflow(waitWorkflow, "my-answer", { threadId: "thread-crash-1", checkpointer });
    expect(resumed.status).toBe("succeeded");
    expect(resumed.output).toMatchObject({ resumed: true, value: "my-answer" });
  });

  it("preserves legacy pre-upgrade claims that lack leaseExpiresAt without silently expiring them", async () => {
    const store = new InMemoryWorkflowRunStore();
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega({ providers: [new EchoModelProvider()] });
    const first = await app.runWorkflow(waitWorkflow, "start", { threadId: "thread-legacy-claim", checkpointer });
    const rec = (await store.get(first.id))!;
    const t0 = 1_700_000_000_000;
    const saved = await store.save({
      workflow: rec.workflow,
      input: rec.input,
      run: rec.run,
      createdAt: rec.createdAt,
      metadata: {
        ...(rec.metadata ?? {}),
        [WORKFLOW_RUN_CLAIM_METADATA_KEY]: {
          claimId: "legacy-claim-1",
          claimedAt: new Date(t0).toISOString(),
          source: "workflow-checkpointer"
        }
      }
    });
    expect(workflowRunClaimIsExpired(saved, t0 + 10_000, 60_000)).toBe(false);
    expect(workflowRunClaimIsExpired(saved, t0 + 70_000, 60_000)).toBe(false);
    expect(workflowRunHasActiveClaim(saved, t0 + 70_000, 60_000)).toBe(true);
    await expect(
      claimWaitingWorkflowRun(store, saved.id, {
        source: "workflow-checkpointer",
        leaseMs: 60_000,
        now: () => t0 + 70_000
      })
    ).rejects.toMatchObject({ refusal: "already_claimed" });
  });

  it("prevents takeover while a slow live resumer renews its claim lease", async () => {
    const store = new InMemoryWorkflowRunStore();
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega({ providers: [new EchoModelProvider()] });
    const first = await app.runWorkflow(waitWorkflow, "start", { threadId: "thread-renew-1", checkpointer });
    const t0 = 1_700_000_000_000;
    const claim = await claimWaitingWorkflowRun(store, first.id, {
      source: "workflow-checkpointer",
      leaseMs: 1_000,
      now: () => t0
    });
    expect(await renewWorkflowRunClaim(store, first.id, claim.claimId, { leaseMs: 1_000, now: () => t0 + 700 })).toBe(true);
    await expect(
      claimWaitingWorkflowRun(store, first.id, { source: "other", leaseMs: 1_000, now: () => t0 + 1_200 })
    ).rejects.toThrow(/already being resumed/);
  });

  it("allows operator forceReleaseWorkflowRunClaim to clear any stranded claim", async () => {
    const store = new InMemoryWorkflowRunStore();
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega({ providers: [new EchoModelProvider()] });
    const first = await app.runWorkflow(waitWorkflow, "start", { threadId: "thread-force-1", checkpointer });
    await claimWaitingWorkflowRun(store, first.id, { source: "workflow-checkpointer" });
    expect(await forceReleaseWorkflowRunClaim(store, first.id)).toBe(true);
    expect(workflowRunClaimId(await store.get(first.id))).toBeUndefined();
    expect(await forceReleaseWorkflowRunClaim(store, first.id)).toBe(false);
  });

  it("lets expiry sweep mark and resume a waiting run whose claim lease has expired", async () => {
    const store = new InMemoryWorkflowRunStore();
    const expWorkflow: AgentWorkflow = {
      ...waitWorkflow,
      id: "lease-exp-wf",
      nodes: [
        { id: "input", kind: "input" },
        { id: "reply", kind: "wait", config: { resumeKey: "answer", expiresAfterMs: 1_000, onExpire: { value: "timed-out" } } },
        { id: "final", kind: "output" }
      ]
    };
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega({ providers: [new EchoModelProvider()] });
    const first = await app.runWorkflow(expWorkflow, "start", { threadId: "thread-exp-1", checkpointer });
    const nowMs = Date.now();
    await claimWaitingWorkflowRun(store, first.id, {
      source: "workflow-checkpointer",
      leaseMs: 500,
      now: () => nowMs
    });
    // At nowMs + 5000, both the wait deadline (1000ms) and the 500ms claim lease have expired
    const future = new Date(nowMs + 5_000);
    const marked = await expireWorkflowRunWaits(store, future);
    expect(marked).toEqual([first.id]);
    const swept = await expireDueWorkflowRuns(
      store,
      async (rec) => ({ ...rec.run, status: "succeeded", output: "timed-out" }),
      { at: future }
    );
    expect(swept.resumed).toEqual([{ id: first.id, status: "succeeded" }]);
  });
});
