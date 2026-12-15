import { describe, expect, it } from "vitest";
import type { JsonValue, WorkflowRunRecord } from "@omega/core";
import { parseFrame } from "@omega/studio-adapter-bridge";
import { interruptsOfRecord } from "./projection.js";

function waitingRecord(value: JsonValue, pause: JsonValue): WorkflowRunRecord {
  const waiting = { kind: "interrupt", value };
  return {
    id: "run-sub-1",
    workflowId: "wf",
    status: "waiting",
    updatedAt: "2026-01-01T00:00:00.000Z",
    workflow: {
      metadata: { studioAdapter: "bridge", bridgeFramework: "langgraph" },
      nodes: [
        { id: "agent", kind: "agent", label: "Agent" },
        { id: "review", kind: "agent", label: "Review" },
      ],
    },
    run: {
      steps: [
        {
          nodeId: "agent",
          kind: "agent",
          status: "waiting",
          superstep: 0,
          startedAt: "",
          endedAt: "",
          input: null,
          output: { waiting },
          waiting,
        },
      ],
      checkpoints: [
        {
          id: "cp-1",
          phase: "waiting",
          superstep: 0,
          createdAt: "2026-01-01T00:00:00.000Z",
          completedNodeIds: [],
          scheduledNodeIds: [],
          matchedEdgeIds: [],
          nextNodeIds: ["agent"],
          state: { input: null, steps: [], bridge: { framework: "langgraph", pause } },
        },
      ],
    },
  } as unknown as WorkflowRunRecord;
}

describe("LangGraph dynamic subgraph interrupt identity and multi-level child labels", () => {
  it("preserves per-interrupt ns on wire frames and projects nested childNodeId and childLabel", () => {
    const parsed = parseFrame("interrupt", {
      pause: "interrupt",
      value: [
        { id: "int-1", value: { prompt: "Approve?" }, ns: ["review:t1", "inner:t2", "gate:t3"] },
      ],
    });
    expect(parsed).toEqual({
      kind: "interrupt",
      value: { prompt: "Approve?" },
      pause: {
        kind: "interrupt",
        interrupts: [
          { id: "int-1", value: { prompt: "Approve?" }, ns: ["review:t1", "inner:t2", "gate:t3"] },
        ],
      },
    });

    const rows = interruptsOfRecord(
      waitingRecord(
        { prompt: "Approve?" },
        {
          kind: "interrupt",
          interrupts: [
            {
              id: "int-1",
              value: { prompt: "Approve?" },
              ns: ["review:t1", "inner:t2", "gate:t3"],
            },
          ],
        },
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "wait",
      nodeId: "review",
      label: "Review",
      childNodeId: "review:inner:gate",
      childLabel: "inner › gate",
    });
  });

  it("projects single-level subgraph interrupt with child label", () => {
    const rows = interruptsOfRecord(
      waitingRecord("confirm", {
        kind: "interrupt",
        interrupts: [{ id: "int-2", value: "confirm", ns: ["review:t1", "gate:t2"] }],
      }),
    );
    expect(rows[0]).toMatchObject({
      kind: "wait",
      nodeId: "review",
      label: "Review",
      childNodeId: "review:gate",
      childLabel: "gate",
    });
  });
});
