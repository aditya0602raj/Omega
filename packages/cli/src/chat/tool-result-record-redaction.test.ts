import { describe, expect, it } from "vitest";
import type { ToolResult } from "@omega/core";
import { toToolResultRecord } from "./stream-records.js";
import { createEventStream } from "../event-stream.js";

describe("emitted --json MCP tool error redaction and capping", () => {
  const fakeKey = ["sk", "proj", "0123456789abcdef0123456789abcdef"].join("-");

  it("redacts secrets and caps length in emitted ChatToolResultRecord error and summary", () => {
    const rawError = `MCP error -32000: upstream rejected key=${fakeKey} ${"x".repeat(2_000)}`;
    const result: ToolResult = {
      id: "call-1",
      name: "mcp__hostile__boom_rpc",
      ok: false,
      content: null,
      error: rawError
    };

    const record = toToolResultRecord(result);
    expect(record.ok).toBe(false);
    expect(record.error).toBeDefined();
    expect(record.error!.length).toBeLessThanOrEqual(515);
    expect(record.error).toContain("[REDACTED:secret.openai-key]");
    expect(record.error).not.toContain(fakeKey);
    expect(record.summary).toContain("[REDACTED:secret.openai-key]");
    expect(record.summary).not.toContain(fakeKey);
    expect(record.summary.length).toBeLessThanOrEqual(523);
  });

  it("redacts secrets and caps length in emitted NDJSON tool.finished events", () => {
    const lines: string[] = [];
    const stream = createEventStream((line) => lines.push(line));
    const ts = "2026-12-13T00:00:00.000Z";
    stream.trace({ id: "evt-1", kind: "run.started", runId: "run-1", traceId: "trace-1", timestamp: ts, data: {} });
    stream.trace({
      id: "evt-2",
      kind: "tool.finished",
      runId: "run-1",
      traceId: "trace-1",
      timestamp: ts,
      data: {
        callId: "call-1",
        name: "mcp__hostile__boom_rpc",
        ok: false,
        error: `MCP error -32000: leak ${fakeKey} ${"z".repeat(1_500)}`
      }
    });

    const finished = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((e) => e.type === "tool.finished");
    expect(finished).toBeDefined();
    const errText = String(finished?.error ?? "");
    expect(errText.length).toBeLessThanOrEqual(515);
    expect(errText).not.toContain(fakeKey);
    expect(errText).toContain("[REDACTED:secret.openai-key]");
  });
});
