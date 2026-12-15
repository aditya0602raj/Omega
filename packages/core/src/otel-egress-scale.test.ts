import { describe, expect, it } from "vitest";
import { OtelEgressSink } from "./otel-egress.js";

describe("OtelEgressSink high-concurrency queue, orphan prevention, and exact stats() accounting", () => {
  it("delivers 1,000 and 5,000 concurrent traces with 0 drops, 0 orphans, and exact event/trace unit accounting", async () => {
    for (const N of [1_000, 5_000]) {
      const exportedSpans: Array<{ traceId: string; spanId: string; parentSpanId?: string }> = [];
      const fetchStub = (async (
        _url: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          resourceSpans?: Array<{
            scopeSpans?: Array<{
              spans?: Array<{ traceId: string; spanId: string; parentSpanId?: string }>;
            }>;
          }>;
        };
        for (const rs of body.resourceSpans ?? []) {
          for (const ss of rs.scopeSpans ?? []) {
            for (const sp of ss.spans ?? []) {
              exportedSpans.push(sp);
            }
          }
        }
        return new Response("{}", { status: 200 });
      }) as typeof globalThis.fetch;

      const sink = new OtelEgressSink({
        flushOnExit: false,
        endpoint: "http://collector.test:4318",
        fetch: fetchStub,
      });

      const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
      const ts = (offset: number) => new Date(baseMs + offset).toISOString();

      for (let i = 0; i < N; i += 1) {
        const traceId = `trace-scale-${N}-${i}`;
        const runId = `run-scale-${N}-${i}`;
        sink.record({
          id: `e1_${i}`,
          traceId,
          runId,
          kind: "run.started",
          timestamp: ts(0),
          data: { agentId: "a" },
        });
        sink.record({
          id: `e2_${i}`,
          traceId,
          runId,
          kind: "model.requested",
          timestamp: ts(1),
          data: { model: "m" },
        });
        sink.record({
          id: `e3_${i}`,
          traceId,
          runId,
          kind: "model.responded",
          timestamp: ts(2),
          data: { model: "m" },
        });
        sink.record({
          id: `e4_${i}`,
          traceId,
          runId,
          kind: "tool.started",
          timestamp: ts(3),
          data: { tool: "add" },
        });
      }
      for (let i = 0; i < N; i += 1) {
        const traceId = `trace-scale-${N}-${i}`;
        const runId = `run-scale-${N}-${i}`;
        sink.record({
          id: `e5_${i}`,
          traceId,
          runId,
          kind: "tool.finished",
          timestamp: ts(4),
          data: { tool: "add" },
        });
        sink.record({
          id: `e6_${i}`,
          traceId,
          runId,
          kind: "run.finished",
          timestamp: ts(5),
          data: {},
        });
      }
      await sink.flush();
      const s = sink.stats();
      const totalDropped = Object.values(s.dropped).reduce((a, b) => a + b, 0);
      expect(s.dropped.queue_full).toBe(0);
      expect(s.recorded).toBe(N * 6);
      expect(s.exportedEvents).toBe(N * 6);
      expect(s.tracesExported).toBe(N);
      expect(s.tracesDropped).toBe(0);
      expect(s.recorded).toBe(s.exportedEvents + totalDropped);
      expect(exportedSpans.length).toBe(N * 3);

      const spanIds = new Set(exportedSpans.map((sp) => sp.spanId));
      const orphans = exportedSpans.filter(
        (sp) => sp.parentSpanId && !spanIds.has(sp.parentSpanId),
      );
      expect(orphans).toHaveLength(0);
      sink.close();
    }
  }, 45_000);

  it("sheds whole traces on queue overflow with 0 orphan spans and exact stats() event reconciliation", async () => {
    const exportedSpans: Array<{ traceId: string; spanId: string; parentSpanId?: string }> = [];
    const sink = new OtelEgressSink({
      flushOnExit: false,
      endpoint: "http://collector.test:4318",
      maxQueue: 4,
      fetch: (async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          resourceSpans?: Array<{
            scopeSpans?: Array<{
              spans?: Array<{ traceId: string; spanId: string; parentSpanId?: string }>;
            }>;
          }>;
        };
        for (const rs of body.resourceSpans ?? []) {
          for (const ss of rs.scopeSpans ?? []) {
            for (const sp of ss.spans ?? []) exportedSpans.push(sp);
          }
        }
        return new Response("{}", { status: 200 });
      }) as typeof globalThis.fetch,
    });
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const ts = (offset: number) => new Date(baseMs + offset).toISOString();
    for (let i = 0; i < 6; i += 1) {
      sink.record({
        id: `s1_${i}`,
        traceId: `t_${i}`,
        runId: `r_${i}`,
        kind: "run.started",
        timestamp: ts(i),
        data: { agentId: "a" },
      });
    }
    sink.record({
      id: "late_tool_s",
      traceId: "t_0",
      runId: "r_0",
      kind: "tool.started",
      timestamp: ts(10),
      data: { tool: "add" },
    });
    sink.record({
      id: "late_tool_f",
      traceId: "t_0",
      runId: "r_0",
      kind: "tool.finished",
      timestamp: ts(11),
      data: { tool: "add" },
    });
    sink.record({
      id: "late_run_f",
      traceId: "t_0",
      runId: "r_0",
      kind: "run.finished",
      timestamp: ts(12),
      data: {},
    });
    await sink.flush();

    const spanIds = new Set(exportedSpans.map((sp) => sp.spanId));
    const orphans = exportedSpans.filter((sp) => sp.parentSpanId && !spanIds.has(sp.parentSpanId));
    expect(orphans).toHaveLength(0);

    const s = sink.stats();
    const totalDropped = Object.values(s.dropped).reduce((a, b) => a + b, 0);
    expect(s.dropped.queue_full).toBeGreaterThanOrEqual(5);
    expect(s.tracesDropped).toBeGreaterThanOrEqual(2);
    expect(s.recorded).toBe(s.exportedEvents + totalDropped);
    sink.close();
  });
});
