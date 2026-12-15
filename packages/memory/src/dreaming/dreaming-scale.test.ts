import { monitorEventLoopDelay } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { DreamingEngine } from "./engine.js";
import { InMemoryMemoryStore } from "../stores/memory.js";
import { detectPlainLanguageContradictions } from "../memory-plain-contradictions.js";

describe("DreamingEngine & plain-language contradiction scale (K=5,000)", () => {
  it("completes dry-run dream cycle on 5,000 same-key records under 5s, <500MB heap delta, and <200ms event-loop block", async () => {
    const store = new InMemoryMemoryStore();
    const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const K = 5_000;
    for (let i = 0; i < K; i += 1) {
      await store.put({
        scope: "workspace",
        workspaceId: "ws-society",
        kind: "fact",
        tags: [],
        importance: 0.5,
        content: `Build status is state-${i}`,
        createdAt: new Date(baseMs + i * 1000).toISOString(),
        updatedAt: new Date(baseMs + i * 1000).toISOString(),
        metadata: { fact: { subject: "build", relation: "status", object: `state-${i}` } }
      });
    }

    const engine = new DreamingEngine({ store });
    const heapBefore = process.memoryUsage().heapUsed;
    const monitor = monitorEventLoopDelay({ resolution: 5 });
    monitor.enable();
    const start = performance.now();
    const result = await engine.runDreamCycle({ dryRun: true });
    const elapsedMs = performance.now() - start;
    monitor.disable();
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    const maxLoopDelayMs = monitor.max / 1e6;

    expect(result.status).toBe("dry_run");
    expect(elapsedMs).toBeLessThan(5_000);
    expect(heapDeltaMb).toBeLessThan(500);
    expect(maxLoopDelayMs).toBeLessThan(200);
  }, 30_000);

  it("handles 5,000 negation-phrased records in linear time without O(K^2) blowup", async () => {
    const store = new InMemoryMemoryStore();
    const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const K = 5_000;
    const records = [];
    for (let i = 0; i < K; i += 1) {
      const rec = await store.put({
        scope: "workspace",
        workspaceId: "ws-neg",
        kind: "fact",
        tags: [],
        importance: 0.5,
        content: i % 2 === 0 ? `alice uses widget${i}` : `alice no longer uses widget${i - 1}`,
        createdAt: new Date(baseMs + i * 1000).toISOString(),
        updatedAt: new Date(baseMs + i * 1000).toISOString()
      });
      records.push(rec);
    }

    const start = performance.now();
    const findings = detectPlainLanguageContradictions(records);
    const elapsedMs = performance.now() - start;
    expect(findings.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(2_000);
  }, 15_000);
});
