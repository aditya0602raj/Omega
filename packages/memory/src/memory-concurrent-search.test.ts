import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MemoryEmbedder } from "./embedding.js";
import { FileMemoryStore, InMemoryMemoryStore } from "./stores/memory.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function delayedEmbedder(delayMs: number): MemoryEmbedder {
  return {
    async embed(text) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const code = text.charCodeAt(0) || 1;
      return [Math.sin(code), Math.cos(code), 1];
    }
  };
}

describe("concurrent memory search per-row revalidation", () => {
  it("never returns empty on InMemoryMemoryStore with 100 and 1,000 concurrent searchers and writers under a 20 ms embedder", async () => {
    for (const agentCount of [100, 1000]) {
      const store = new InMemoryMemoryStore({ embedder: delayedEmbedder(20), selector: null });
      await Promise.all(
        Array.from({ length: agentCount }, (_, i) =>
          store.put({
            scope: "workspace", importance: 0.5,
            kind: "semantic",
            workspaceId: "ws-" + i,
            content: "agent-" + i + " favorite color is cobalt",
            tags: ["fact", "agent-" + i]
          })
        )
      );

      let emptyCount = 0;
      await Promise.all(
        Array.from({ length: agentCount }, async (_, i) => {
          const searchPromise = store.search({
            text: "favorite color cobalt",
            workspaceId: "ws-" + i,
            scopes: ["workspace"],
            limit: 5
          });
          // Concurrent write to another workspace while embedder is in flight
          const writePromise = store.put({
            scope: "workspace", importance: 0.5,
            kind: "episodic",
            workspaceId: "ws-other-" + i,
            content: "concurrent note " + i,
            tags: ["note"]
          });
          const [results] = await Promise.all([searchPromise, writePromise]);
          if (results.length === 0) emptyCount += 1;
        })
      );
      expect(emptyCount).toBe(0);
    }
  }, 60_000);

  it("never returns empty on FileMemoryStore with 50 concurrent searchers and writers under an embedder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-mem-conc-file-"));
    dirs.push(dir);
    const store = new FileMemoryStore(path.join(dir, "store.json"), { embedder: delayedEmbedder(15), selector: null });

    const agentCount = 50;
    for (let i = 0; i < agentCount; i += 1) {
      await store.put({
        scope: "workspace", importance: 0.5,
        kind: "semantic",
        workspaceId: "ws-" + i,
        content: "agent-" + i + " deployment region is eu-west",
        tags: ["fact"]
      });
    }

    let emptyCount = 0;
    await Promise.all(
      Array.from({ length: agentCount }, async (_, i) => {
        const searchPromise = store.search({
          text: "deployment region eu-west",
          workspaceId: "ws-" + i,
          scopes: ["workspace"],
          limit: 5
        });
        const writePromise = store.put({
          scope: "workspace", importance: 0.5,
          kind: "episodic",
          workspaceId: "ws-write-" + i,
          content: "concurrent file note " + i,
          tags: ["note"]
        });
        const [results] = await Promise.all([searchPromise, writePromise]);
        if (results.length === 0) emptyCount += 1;
      })
    );
    expect(emptyCount).toBe(0);
  }, 60_000);

  it("drops only a row deleted or mutated during an in-flight search while keeping untouched matching rows", async () => {
    let releaseEmbed!: () => void;
    let enteredEmbed!: () => void;
    const embedEntered = new Promise<void>((r) => { enteredEmbed = r; });
    const embedGate = new Promise<void>((r) => { releaseEmbed = r; });
    let holdOnce = true;

    const store = new InMemoryMemoryStore({
      selector: null,
      embedder: {
        async embed() {
          if (holdOnce) {
            holdOnce = false;
            enteredEmbed();
            await embedGate;
          }
          return [1, 0, 0];
        }
      }
    });

    const keep = await store.put({ scope: "workspace", importance: 0.5, kind: "semantic", workspaceId: "ws-1", content: "alpha release checklist", tags: ["release"] });
    const dropDeleted = await store.put({ scope: "workspace", importance: 0.5, kind: "semantic", workspaceId: "ws-1", content: "beta release checklist", tags: ["release"] });
    const dropUpdated = await store.put({ scope: "workspace", importance: 0.5, kind: "semantic", workspaceId: "ws-1", content: "gamma release checklist", tags: ["release"] });

    const searchPromise = store.search({ text: "release checklist", workspaceId: "ws-1", scopes: ["workspace"], limit: 10 });
    await embedEntered;

    await store.delete(dropDeleted.id);
    await store.update(dropUpdated.id, { content: "gamma mutated checklist" });
    releaseEmbed();

    const results = await searchPromise;
    const ids = results.map((r) => r.record.id);
    expect(ids).toContain(keep.id);
    expect(ids).not.toContain(dropDeleted.id);
    expect(ids).not.toContain(dropUpdated.id);
  });
});
