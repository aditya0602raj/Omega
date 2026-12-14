import { describe, expect, it } from "vitest";
import { STUDIO_RUN_STEERS_PROTOCOL, type StudioRunSteerTraceRecord } from "@omega/studio-protocol";
import { reconcileTargetSteers } from "./run-steer-inspection.js";

const agent = { id: "researcher", name: "Researcher" };
const t1 = "2026-12-12T10:00:01.000Z";
const t2 = "2026-12-12T10:00:02.000Z";
const t3 = "2026-12-12T10:00:03.000Z";

describe("reconcileTargetSteers", () => {
  it("reconciles queued receipts against core delivered and not_delivered trace events with one row per steer", () => {
    const traces: readonly StudioRunSteerTraceRecord[] = [
      { protocol: STUDIO_RUN_STEERS_PROTOCOL, runId: "run_1", status: "delivered", step: 4, afterTool: "web_search", from: "user:ada", at: t2 },
      { protocol: STUDIO_RUN_STEERS_PROTOCOL, runId: "run_1", status: "not_delivered", reason: "finished_first", from: null, at: t3 }
    ];
    const receipts = [
      { targetRunId: "run_1", actor: "user:ada", agent, status: "queued" as const, step: null, afterTool: null, resend: undefined, source: "runtime" as const, submittedAt: t1, time: t1, seq: 1 },
      { targetRunId: "run_1", actor: "local", agent, status: "queued" as const, step: null, afterTool: null, resend: undefined, source: "runtime" as const, submittedAt: t2, time: t2, seq: 2 },
      { targetRunId: "run_1", actor: "local", agent, status: "not_delivered" as const, step: null, afterTool: null, resend: 'omega runs steer run_1 "<message>"', source: "route" as const, submittedAt: t3, time: t3, seq: 3 }
    ];
    const rows = reconcileTargetSteers("run_1", traces, receipts, true, agent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ runId: "run_1", actor: "user:ada", agent, status: "delivered", step: 4, afterTool: "web_search", at: t2 });
    expect(rows[1]).toEqual({ runId: "run_1", actor: "local", agent, status: "not_delivered", reason: "finished_first", resend: 'omega runs steer run_1 "<message>"', at: t3 });
    expect(rows[2]).toEqual({ runId: "run_1", actor: "local", agent, status: "not_delivered", reason: "finished_first", resend: 'omega runs steer run_1 "<message>"', at: t3 });
  });

  it("never leaves a queued receipt stuck as queued once the target run has ended even without a trace event", () => {
    const receipts = [
      { targetRunId: "run_2", actor: "local", agent, status: "queued" as const, step: null, afterTool: null, resend: undefined, source: "runtime" as const, submittedAt: t1, time: t1, seq: 1 }
    ];
    expect(reconcileTargetSteers("run_2", [], receipts, false, agent)).toEqual([
      { runId: "run_2", actor: "local", agent, status: "queued", at: t1 }
    ]);
    expect(reconcileTargetSteers("run_2", [], receipts, true, agent)).toEqual([
      { runId: "run_2", actor: "local", agent, status: "not_delivered", reason: "finished_first", resend: 'omega runs steer run_2 "<message>"', at: t1 }
    ]);
  });

  it("projects core trace settlements even when no HTTP receipt exists", () => {
    const traces: readonly StudioRunSteerTraceRecord[] = [
      { protocol: STUDIO_RUN_STEERS_PROTOCOL, runId: "run_3", status: "delivered", step: 2, afterTool: null, from: "user:cli", at: t2 }
    ];
    expect(reconcileTargetSteers("run_3", traces, [], true, agent)).toEqual([
      { runId: "run_3", actor: "user:cli", agent, status: "delivered", step: 2, at: t2 }
    ]);
  });
});
