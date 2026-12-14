// @vitest-environment jsdom
// Durable run.steer rows in TurnView (story), TurnSteers, ChatAskState, and optimistic cache reconciliation.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioChatAgentMessage, StudioNodeToolCall, StudioRunSteer, StudioRunView } from "@omega/studio-protocol/client";
import type { TurnViewProps } from "./TurnView.js";
import { clearSteerReceipt, noteSteerReceipt } from "../chat/ask-steer-receipts.js";

const held = vi.hoisted(() => ({ steer: vi.fn() }));
const connection = vi.hoisted(() => ({
  info: { capabilities: ["runs", "trace"] },
  call: (work: (api: unknown) => Promise<unknown>) => work({
    entries: async () => ({ entries: [{ id: "planner", label: "Planner" }, { id: "researcher", label: "Researcher" }] }),
    steer: (...args: unknown[]) => held.steer(...args)
  })
}));
vi.mock("../connection/ConnectionProvider.js", () => ({ useConnection: () => ({ connection, epoch: 0 }), useOptionalConnection: () => undefined }));
vi.mock("@omega/studio-protocol/client", async (original) => ({
  ...(await original<typeof import("@omega/studio-protocol/client")>()),
  getRunCalls: vi.fn((_api: unknown, runId: string, nodeId: string) => Promise.resolve({ runId, nodeId, contentLane: "local", throughSeq: 9, streaming: null, calls: [] }))
}));
vi.mock("../fork/useParentRun.js", () => ({ useParentRun: () => undefined }));
vi.mock("./StepsGroup.js", () => ({ StepsGroup: () => null }));
vi.mock("./RunLineView.js", () => ({ RunLineView: () => null }));
vi.mock("./AnswerView.js", () => ({ AnswerView: () => null }));
vi.mock("../drift/OlderGraphNote.js", () => ({ OlderGraphNote: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { TurnView } = await import("./TurnView.js");
const { ChatAskState } = await import("../chat/ChatAskState.js");

const at = "2026-12-12T10:00:00.000Z";
const steps = [{ nodeId: "input", kind: "input", status: "succeeded", input: "Research it" }, { nodeId: "planner", kind: "agent", status: "succeeded" }] as unknown as StudioRunView["steps"];
const runView = (extra: Partial<StudioRunView>): StudioRunView => ({
  id: "run_planner_1", workflowId: "planner", traceId: "t1", status: "succeeded",
  createdAt: at, updatedAt: at, startedAt: at, endedAt: at, output: null, supersteps: 2, steps, checkpoints: [],
  threadId: "thread_1", entryId: "planner", ...extra
});
const turnProps = (shown: StudioRunView, status: TurnViewProps["record"]["status"] = "succeeded"): TurnViewProps => {
  const version = { runId: shown.id, number: 1, createdMs: Date.parse(at), relation: "as-written", parentNumber: undefined } as const;
  return {
    turn: { number: 1, versions: [version] }, version,
    record: { runId: shown.id, status, view: shown, totals: undefined, decisions: [], live: undefined },
    parent: undefined, agent: "Planner", graph: undefined, selected: true, saysPageStatus: true, atRest: true, last: true,
    level: "answers", setLevel: () => undefined, canRetry: false, selectedNodeId: undefined,
    link: "#/t/thread_1?run=run_planner_1", onSelectNode: () => undefined, onWhy: () => undefined,
    onPickVersion: () => undefined, onRetried: () => undefined, onDecided: () => undefined,
    canOpenRecord: true, primary: { kind: "composer" }, activeDecision: undefined,
    onChooseDecision: () => undefined, onRetryPlan: () => undefined
  };
};

let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  held.steer.mockReset();
  clearSteerReceipt("run_researcher_1");
  clearSteerReceipt("run_researcher_opt");
  window.location.hash = "#/t/thread_1?run=run_planner_1";
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  host.remove();
});

async function renderTurn(shown: TurnViewProps): Promise<void> {
  root = createRoot(host);
  await act(async () => { root!.render(<TurnView {...shown} />); });
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe("durable run.steer rows in Studio story and Chat", () => {
  it("renders no steer row and no 0 steers text when a run was never steered", async () => {
    await renderTurn(turnProps(runView({})));
    expect(host.querySelector('[data-testid="turn-steers"]')).toBeNull();
    expect(host.querySelector('[data-testid="run-steer-row"]')).toBeNull();
    expect(host.textContent).not.toMatch(/0 steers/i);
  });

  it("renders delivered (with and without afterTool), queued, and not_delivered rows from server steers", async () => {
    const steers: readonly StudioRunSteer[] = [
      { runId: "run_planner_1", actor: "local", agent: { id: "researcher", name: "Researcher" }, status: "delivered", step: 4, afterTool: "web_search", at },
      { runId: "run_planner_1", actor: "user:ada", agent: { id: "researcher", name: "Researcher" }, status: "delivered", step: 2, at },
      { runId: "run_planner_1", actor: "local", agent: { id: "researcher", name: "Researcher" }, status: "queued", at },
      { runId: "run_planner_1", actor: "local", agent: { id: "researcher", name: "Researcher" }, status: "not_delivered", reason: "finished_first", resend: 'omega runs steer run_planner_1 "<message>"', at }
    ];
    await renderTurn(turnProps(runView({ steers })));
    const rows = Array.from(host.querySelectorAll('[data-testid="run-steer-row"]'));
    expect(rows).toHaveLength(4);
    expect(rows[0]!.textContent).toBe("You steered Researcher - delivered at step 4 after web_search");
    expect(rows[1]!.textContent).toBe("user:ada steered Researcher - delivered at step 2");
    expect(rows[2]!.textContent).toBe("You steered Researcher - queued");
    expect(rows[3]!.textContent).toContain("You steered Researcher - not delivered (finished first). Resend:");
    expect(rows[3]!.querySelector("code")?.textContent).toContain('omega runs steer run_planner_1 "<message>"');
  });

  it("shows an asked child run's durable steer under its ask row across reloads with no duplicate row", async () => {
    const done = { status: "done", code: null, agentId: "researcher", agentName: "Researcher", sent: 1, limit: null, runId: "run_researcher_1", open: false };
    const steers: readonly StudioRunSteer[] = [
      { runId: "run_researcher_1", actor: "local", agent: { id: "researcher", name: "Researcher" }, status: "delivered", step: 4, afterTool: "web_search", at }
    ];
    await renderTurn(turnProps(runView({
      askCalls: [{ callId: "ask-1", toolName: "ask_agent", ask: done, result: { askId: "a", status: "done", answer: "ok", runId: "run_researcher_1" } }] as never,
      steers
    })));
    // Rendered under the ask row, NOT duplicated in TurnSteers.
    expect(host.querySelectorAll('[data-testid="turn-asks"] [data-testid="run-steer-row"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="turn-asks"] [data-testid="run-steer-row"]')?.textContent)
      .toBe("You steered Researcher - delivered at step 4 after web_search");
    expect(host.querySelector('[data-testid="turn-steers"]')).toBeNull();
  });

  it("uses ask-steer-receipts only as an optimistic cache until server steers arrive (1 row per steer)", async () => {
    const message: StudioChatAgentMessage = {
      role: "agent", turn: "t1", runId: "run_planner_1", status: "running", text: "", error: null, toolCalls: []
    };
    const tool = {
      callId: "ask-1", toolName: "ask_agent", source: "model", tag: null, status: "running", startedAt: at, durationMs: null, progress: [], error: null,
      arguments: { agent: "researcher", request: "Find data" }, askedRunId: "run_researcher_opt", askedAgentId: "researcher"
    } as unknown as StudioNodeToolCall;

    noteSteerReceipt("run_researcher_opt", {
      runId: "run_researcher_opt", status: "queued", agent: { id: "researcher", name: "Researcher" },
      receipt: "Steer queued for Researcher; it lands at the next step."
    }, 0);

    root = createRoot(host);
    // Before next read: optimistic receipt shows.
    await act(async () => {
      root!.render(<ChatAskState message={message} agent="Planner" tools={[tool]} names={new Map([["researcher", "Researcher"]])} toolsShown={false} />);
    });
    expect(host.querySelectorAll('[data-testid="chat-ask-steer-receipt"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="run-steer-row"]')).toHaveLength(0);

    // Next server read arrives with delivered steer: optimistic cache is superseded (1 row total, no duplicate).
    const steers: readonly StudioRunSteer[] = [
      { runId: "run_researcher_opt", actor: "local", agent: { id: "researcher", name: "Researcher" }, status: "delivered", step: 3, afterTool: "web_search", at }
    ];
    await act(async () => {
      root!.render(<ChatAskState message={{ ...message, steers }} agent="Planner" tools={[tool]} names={new Map([["researcher", "Researcher"]])} toolsShown={false} steers={steers} />);
    });
    expect(host.querySelectorAll('[data-testid="chat-ask-steer-receipt"]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-testid="run-steer-row"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="run-steer-row"]')?.textContent)
      .toBe("You steered Researcher - delivered at step 3 after web_search");
  });
});
