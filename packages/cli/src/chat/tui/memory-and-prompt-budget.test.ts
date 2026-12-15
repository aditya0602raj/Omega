import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { InMemoryTraceSink, type ToolDefinition, type TraceEvent } from "@omega/core";
import { chatAgent } from "../agent-runtime.js";
import { createTrajectDbBridge } from "../trajectdb-bridge.js";
import { CHAT_TRACE_SINK_MAX_EVENTS, perTurnTraceSink } from "../turn-trace-sink.js";
import { resolveChatToolSurface, chatToolSurfaceVisibleTools } from "../tool-surface.js";
import { applyTuiEvent, initialTuiState, MAX_SETTLED_TOOL_CARD_CHARS, MAX_TUI_MESSAGES } from "./state.js";
import { buildTranscriptEntries } from "./transcript-source.js";
import { filesTouchedInDiffs, writerCardDiffs } from "./turn-summary.js";

function makeTraceEvent(turn: number, idx: number): TraceEvent {
  return {
    id: `ev-${turn}-${idx}`,
    runId: `run-${turn}`,
    traceId: `trace-${turn}`,
    kind: "span.custom",
    timestamp: new Date().toISOString(),
    data: { turn, payload: "x".repeat(512) }
  };
}

function stubTool(name: string): ToolDefinition {
  return {
    name,
    description: `Execute ${name} in the workspace.`,
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, query: { type: "string" } },
      additionalProperties: false
    },
    execute: async () => "ok"
  };
}

describe("TUI memory bounds, trivial-turn prompt budget, and TrajectDB user isolation", () => {
  it("caps trace sinks across 200 turns at CHAT_TRACE_SINK_MAX_EVENTS and preserves current turn /why events after eviction", () => {
    const shared = new InMemoryTraceSink({ maxEvents: CHAT_TRACE_SINK_MAX_EVENTS });
    for (let turn = 1; turn <= 200; turn += 1) {
      const start = shared.events.length;
      const anchor = shared.events.at(-1);
      for (let i = 0; i < 8; i += 1) {
        shared.record(makeTraceEvent(turn, i));
      }
      const turnSlice = perTurnTraceSink(shared, start, { anchor, traceId: `trace-${turn}` });
      expect(turnSlice.events.length).toBeGreaterThanOrEqual(8);
      expect(turnSlice.events.length).toBeLessThanOrEqual(CHAT_TRACE_SINK_MAX_EVENTS);
      expect(turnSlice.events.some((e) => e.traceId === `trace-${turn}`)).toBe(true);
    }
    expect(shared.events.length).toBeLessThanOrEqual(CHAT_TRACE_SINK_MAX_EVENTS);
  });

  it("searches trajectories older than the 200-record in-memory cache without silent truncation", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-traject-200-home-"));
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-traject-200-ws-"));
    try {
      const env = { ...process.env, OMEGA_HOME: home };
      const bridge = createTrajectDbBridge({ workspaceRoot: workspace, env, autoDetect: false });
      await bridge.recordTurn({
        workspace,
        goal: "needle-ancient-zebra-migration fix database index",
        model: "local-model",
        status: "completed",
        lessons: ["needle-ancient-zebra-migration lesson"]
      });
      for (let i = 0; i < 210; i += 1) {
        await bridge.recordTurn({
          workspace,
          goal: `routine task number ${i}`,
          model: "local-model",
          status: "completed"
        });
      }
      expect(bridge.getStatus().totalTrajectories).toBe(211);
      const hits = await bridge.search("needle-ancient-zebra-migration", { limit: 5 });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]?.record.goal).toContain("needle-ancient-zebra-migration");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("caps settled TuiToolCard output and raw payloads across 200 tool-heavy turns", () => {
    let state = initialTuiState({
      model: "gpt-4o-mini",
      sandbox: true,
      turn: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costPriced: false,
      bgTasks: 0,
      busy: false,
      statusLabel: "ready"
    });
    const hugePayload = "A".repeat(120_000);
    for (let turn = 1; turn <= 200; turn += 1) {
      state = applyTuiEvent(state, { type: "localEcho", text: `Turn ${turn}: what is ${turn} + 1?` });
      state = applyTuiEvent(state, {
        type: "tool",
        tool: {
          id: `t-${turn}`,
          name: "shell",
          detail: "echo ok",
          state: "ok",
          output: hugePayload,
          raw: hugePayload
        }
      });
      state = applyTuiEvent(state, { type: "streamDelta", text: `${turn + 1}` });
      state = applyTuiEvent(state, { type: "streamEnd" });
    }
    expect(state.messages.length).toBeGreaterThan(MAX_TUI_MESSAGES);
    const toolMessages = state.messages.filter((m) => m.tool !== undefined);
    expect(toolMessages.length).toBeGreaterThan(0);
    for (const msg of toolMessages) {
      expect(msg.tool!.output!.length).toBeLessThanOrEqual(MAX_SETTLED_TOOL_CARD_CHARS + 64);
      expect(msg.tool!.raw!.length).toBeLessThanOrEqual(MAX_SETTLED_TOOL_CARD_CHARS + 64);
      expect(msg.tool!.output).toContain("chars truncated");
    }
  });

  it("isolates TrajectDB trajectories strictly by userId and skips recall on trivial arithmetic prompts", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-traject-home-"));
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-traject-ws-"));
    try {
      const env = { ...process.env, OMEGA_HOME: home };
      const ana = createTrajectDbBridge({ workspaceRoot: workspace, env, userId: "telegram-user-42", autoDetect: false });
      const bo = createTrajectDbBridge({ workspaceRoot: workspace, env, userId: "telegram-user-43", autoDetect: false });

      expect(ana.storePath).not.toBe(bo.storePath);
      await bo.recordTurn({
        workspace,
        goal: "my name is Bo and my deploy window is Friday",
        model: "local-model",
        status: "completed",
        lessons: ["Bo prefers Friday deploys"]
      });

      const anaRecall = await ana.recallForPrompt("what is my name and deploy window?");
      expect(anaRecall.hits).toEqual([]);
      expect(anaRecall.hint).toBeUndefined();

      const boRecall = await bo.recallForPrompt("what is my name and deploy window?");
      expect(boRecall.hits.length).toBe(1);
      expect(boRecall.hint).toContain("my name is Bo");

      const trivialRecall = await bo.recallForPrompt("Turn 2: what is 51 + 29? Answer with just the number.");
      expect(trivialRecall.hits).toEqual([]);
      expect(trivialRecall.hint).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("keeps core-surface chat prompt + tool schemas well under the 8k-token budget for trivial turns", () => {
    const inventory: ToolDefinition[] = [
      "file_read", "file_list", "find_files", "grep", "file_write", "edit_file",
      "file_delete", "file_move", "shell", "web_search", "web_fetch", "remember",
      "recall", "tool_search", "browser_open", "browser_click", "run_task_tree",
      "dispatch_task_tree", "start_background_task", "delegate_to_society",
      "safety_status", "workflow_status", "organism_status", "extract_pdf"
    ].map(stubTool);
    const surface = resolveChatToolSurface({ env: {}, tools: inventory });
    const visible = chatToolSurfaceVisibleTools(surface, inventory);
    const built = chatAgent("openai:gpt-4o-mini", inventory, undefined, {
      cwd: "/tmp/workspace",
      platform: "darwin-arm64",
      model: "openai:gpt-4o-mini",
      toolSurface: surface
    });
    const toolsJson = JSON.stringify(visible.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })));
    const totalChars = built.spec.instructions.length + toolsJson.length;
    const approxTokens = Math.ceil(totalChars / 4);
    expect(approxTokens).toBeLessThan(8_000);
  });
});

describe("TUI long-session memory bounds and recent transcript readability", () => {
  it("caps retained TuiAppState.messages and settled tool card payloads across 250 turns while keeping recent history & compaction bounds", () => {
    let state = initialTuiState({ model: "openai:gpt-4o-mini", busy: false } as Parameters<typeof initialTuiState>[0]);
    const rssBefore = process.memoryUsage().rss;
    const bigOutput = "x".repeat(MAX_SETTLED_TOOL_CARD_CHARS * 2);

    for (let turn = 1; turn <= 250; turn += 1) {
      state = applyTuiEvent(state, { type: "localEcho", text: `Turn ${turn}: what is ${turn} + 1?` });
      state = applyTuiEvent(state, { type: "tool", tool: { id: `t-${turn}`, name: "file_read", state: "ok", output: bigOutput } });
      state = applyTuiEvent(state, { type: "message", message: { id: `a-${turn}`, role: "assistant", text: `Answer ${turn}` } });
    }

    const rssAfter = process.memoryUsage().rss;
    const rssGrowthMb = (rssAfter - rssBefore) / (1024 * 1024);

    // Length stays strictly monotonic so Ink <Static> keeps printing turns past MAX_TUI_MESSAGES,
    // while settled messages older than the latest MAX_TUI_MESSAGES are compacted in-place.
    expect(state.messages.length).toBeGreaterThan(MAX_TUI_MESSAGES);
    expect(rssGrowthMb).toBeLessThan(50);
    const cutoff = state.messages.length - MAX_TUI_MESSAGES;
    for (let i = 0; i < cutoff; i += 1) {
      expect(state.messages[i]!.text).toBe("");
      expect(state.messages[i]!.tool).toBeUndefined();
    }
    expect(state.messages.at(-1)!.text).toBe("Answer 250");
    const transcript = JSON.stringify(buildTranscriptEntries(state.messages.filter((m) => m.compacted !== true), undefined));
    expect(transcript).toContain("Answer 250");
    expect(filesTouchedInDiffs(writerCardDiffs(state.messages, (tool) => tool.name === "file_write"))).toEqual([]);
    for (const msg of state.messages) {
      if (msg.tool?.output !== undefined) {
        expect(msg.tool.output.length).toBeLessThanOrEqual(MAX_SETTLED_TOOL_CARD_CHARS + 64);
      }
    }
  });

  it("preserves per-turn trace attribution after bounded-sink eviction past 500 events", () => {
    const sink = new InMemoryTraceSink({ maxEvents: CHAT_TRACE_SINK_MAX_EVENTS });
    for (let i = 0; i < 650; i += 1) {
      sink.record({ kind: "model.call", traceId: `trace-${i}`, timestamp: new Date().toISOString() } as never);
    }
    expect(sink.events.length).toBeLessThanOrEqual(CHAT_TRACE_SINK_MAX_EVENTS);
    const anchor = sink.events.at(-1);
    const startIndex = sink.events.length;
    sink.record({ kind: "model.call", traceId: "trace-final", timestamp: new Date().toISOString() } as never);
    const slice = perTurnTraceSink(sink, startIndex, { anchor, traceId: "trace-final" });
    expect(slice.events.length).toBeGreaterThanOrEqual(1);
  });
});
