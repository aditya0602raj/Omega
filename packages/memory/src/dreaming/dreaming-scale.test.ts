import { monitorEventLoopDelay } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { InMemoryMemoryStore } from "../stores/memory.js";
import { DreamingEngine } from "./engine.js";

describe("DreamingEngine Phase 2 scale regression", () => {
  it("completes a 5,000 same-key contradiction scan in linear time with bounded memory and event-loop latency", async () => {
    const store = new InMemoryMemoryStore();
    const K = 5_000;
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");

    for (let i = 0; i < K; i += 1) {
      const ts = new Date(baseMs + i * 1000).toISOString();
      await store.put({
        id: `rec_${String(i).padStart(5, "0")}`,
        scope: "workspace",
        workspaceId: "ws-society",
        kind: "semantic",
        content: `build status is state-${i}`,
        tags: ["build", "status"],
        importance: 0.6,
        createdAt: ts,
        updatedAt: ts,
        metadata: {
          fact: {
            subject: "build",
            relation: "status",
            object: `state-${i}`
          }
        }
      });
    }

    const heapBefore = process.memoryUsage().heapUsed;
    const eld = monitorEventLoopDelay({ resolution: 10 });
    eld.enable();

    const started = performance.now();
    const engine = new DreamingEngine({ store });
    const receipt = await engine.runDreamCycle({ dryRun: true });
    const elapsedMs = performance.now() - started;

    eld.disable();
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    const maxEventLoopBlockMs = eld.max / 1e6;

    expect(receipt).toBeDefined();
    expect(elapsedMs).toBeLessThan(5_000);
    expect(heapDeltaMb).toBeLessThan(500);
    expect(maxEventLoopBlockMs).toBeLessThan(200);
  }, 15_000);
});
