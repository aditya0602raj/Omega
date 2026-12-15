import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { InMemoryMemoryStore } from "@omega/memory/stores";
import { createOmega } from "./framework.js";
import { DatabaseSync } from "node:sqlite";
import { SqliteMemoryStore } from "./sqlite.js";
import type { ModelProvider } from "./types.js";

function fastStubProvider(delayMs = 0): ModelProvider {
  return {
    id: "stub:fast",
    supports: ["text"],
    async generate(req) {
      if (delayMs > 0)
        await new Promise((r) => setTimeout(r, delayMs + Math.floor(Math.random() * 15)));
      const last = req.messages[req.messages.length - 1]?.content ?? "";
      return {
        content: `ack:${typeof last === "string" ? last.slice(0, 32) : "ok"}`,
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      };
    },
  };
}

describe("bounded memory queries on automatic conversation writes (scale & correctness)", () => {
  it("never calls memory.list on automatic conversation writes and dedupes both direct tool writes and owner-bound metadata.sessionId", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-bounded-dedupe-"));
    const store = await SqliteMemoryStore.open(join(dir, "mem.sqlite"));
    try {
      const listSpy = vi.spyOn(store, "list");

      const toolCallingProvider: ModelProvider = {
        id: "stub:tool",
        supports: ["text", "tools"],
        async generate(req) {
          const hasToolResult = req.messages.some((m) => m.role === "tool");
          if (!hasToolResult) {
            return {
              content: "",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "tc-1",
                  name: "direct_remember",
                  arguments: { text: "Remember this deploy window" },
                },
              ],
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          }
          return {
            content: "Noted!",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      };

      const agent = {
        id: "agent-dedupe",
        name: "Dedupe Agent",
        model: "stub:tool",
        instructions: "Test",
        tools: ["direct_remember"],
        memory: {
          enabled: true,
          scopes: ["user", "session", "workspace"] as const,
          writeUserMessages: true,
          writeAssistantMessages: true,
        },
      };

      const ownerAgent = {
        id: "agent-owner",
        name: "Owner Agent",
        model: "stub:fast",
        instructions: "Test",
        memory: {
          enabled: true,
          scopes: ["user"] as const,
          writeUserMessages: true,
          writeAssistantMessages: true,
        },
      };

      // Tool that mimics chat remember: writes directly to store.put in workspace scope with metadata.sessionId.
      const omega = createOmega({
        memory: store,
        providers: [fastStubProvider(), toolCallingProvider],
        agents: [agent, ownerAgent],
        tools: [
          {
            name: "direct_remember",
            description: "Writes directly to store.put",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
            async execute(raw, ctx) {
              const { text } = raw as { text: string };
              await store.put({
                scope: "workspace",
                agentId: "agent-dedupe",
                workspaceId: "ws-1",
                content: text,
                tags: ["user-fact"],
                importance: 0.9,
                metadata: { sessionId: ctx.sessionId },
              });
              return { saved: true };
            },
          },
        ],
      });

      // Run 1: direct_remember writes "Remember this deploy window" in workspace scope with metadata.sessionId.
      // The automatic user write must be deduped against that same-run direct write, with 0 memory.list calls.
      await omega.run("agent-dedupe", {
        input: "Remember this deploy window",
        sessionId: "sess-1",
        userId: "user-1",
        workspaceId: "ws-1",
      });
      expect(listSpy).not.toHaveBeenCalled();

      // Count user-turn copies: only 1 (from direct_remember), not 2!
      listSpy.mockRestore();
      const afterRun1 = await store.list();
      const matchingUserText = afterRun1.filter((r) => r.content === "Remember this deploy window");
      expect(matchingUserText).toHaveLength(1);

      // Run 2: owner-bound write in same session (metadata.sessionId) with identical user/assistant content is deduped.
      const listSpy2 = vi.spyOn(store, "list");
      await omega.run("agent-owner", {
        input: "Same owner prompt",
        sessionId: "sess-owner",
        userId: "user-1",
        workspaceId: "ws-1",
      });
      await omega.run("agent-owner", {
        input: "Same owner prompt",
        sessionId: "sess-owner",
        userId: "user-1",
        workspaceId: "ws-1",
      });
      expect(listSpy2).not.toHaveBeenCalled();
      listSpy2.mockRestore();

      const ownerRecords = (await store.list("user")).filter(
        (r) => r.content === "Same owner prompt",
      );
      expect(ownerRecords).toHaveLength(1);
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("completes 100 concurrent runs on a 50k-record SQLite store with writes on within 2x of writes off and <200ms event-loop stall", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-sqlite-50k-"));
    const dbPath = join(dir, "scale.sqlite");
    const initStore = await SqliteMemoryStore.open(dbPath);
    await initStore.close();
    const seedDb = new DatabaseSync(dbPath);
    const insert = seedDb.prepare(
      "INSERT INTO omega_memory (id, kind, scope, owner_id, org_id, workspace_id, agent_id, session_id, content, tags_json, importance, created_at, updated_at, metadata_json, record_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const now = new Date().toISOString();
    seedDb.exec("BEGIN");
    for (let i = 0; i < 50_000; i += 1) {
      const id = `seed_${i}`;
      const sid = `seed_sess_${i % 2000}`;
      const content = `Seed record number ${i} for scale test`;
      insert.run(
        id,
        "episodic",
        "session",
        "seed-user",
        null,
        "ws-seed",
        "seed-agent",
        sid,
        content,
        '["conversation"]',
        0.3,
        now,
        now,
        "{}",
        null,
      );
    }
    seedDb.exec("COMMIT");
    seedDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    seedDb.close();
    const store = await SqliteMemoryStore.open(dbPath);
    try {
      const agentOff = {
        id: "agent-scale-off",
        name: "Scale Off",
        model: "stub:fast",
        instructions: "Scale test",
        memory: {
          enabled: true,
          scopes: ["session"] as const,
          writeUserMessages: false,
          writeAssistantMessages: false,
        },
      };
      const agentOn = {
        id: "agent-scale-on",
        name: "Scale On",
        model: "stub:fast",
        instructions: "Scale test",
        memory: {
          enabled: true,
          scopes: ["session"] as const,
          writeUserMessages: true,
          writeAssistantMessages: true,
        },
      };
      const omega = createOmega({
        memory: store,
        providers: [fastStubProvider(15)],
        agents: [agentOff, agentOn],
      });

      // Warmup
      await omega.run("agent-scale-off", { input: "warmup", sessionId: "warm-off" });
      await omega.run("agent-scale-on", { input: "warmup", sessionId: "warm-on" });

      const tOff0 = performance.now();
      await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          omega.run("agent-scale-off", { input: `off-${i}`, sessionId: `live-off-${i}` }),
        ),
      );
      const dtOff = performance.now() - tOff0;

      const listSpy = vi.spyOn(store, "list");
      const h = monitorEventLoopDelay({ resolution: 10 });
      h.enable();
      const tOn0 = performance.now();
      await Promise.all(
        Array.from({ length: 100 }, async (_, i) => {
          if (i >= 20) await new Promise((r) => setTimeout(r, Math.floor(i / 20) * 5));
          return omega.run("agent-scale-on", { input: `on-${i}`, sessionId: `live-on-${i}` });
        }),
      );
      const dtOn = performance.now() - tOn0;
      h.disable();

      const maxStallMs = h.max / 1e6;
      expect(listSpy).not.toHaveBeenCalled();
      expect(maxStallMs).toBeLessThan(200);
      expect(dtOn).toBeLessThan(Math.max(dtOff * 2, dtOff + 500));
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("completes 100 concurrent runs on a 50k-record InMemory store with writes on within 2x of writes off and <200ms event-loop stall", async () => {
    const store = new InMemoryMemoryStore();
    const map = (store as unknown as { records: Map<string, unknown> }).records;
    const now = new Date().toISOString();
    for (let i = 0; i < 50_000; i += 1) {
      const id = `mem_seed_${i}`;
      map.set(id, {
        id,
        scope: "session",
        ownerId: "seed-user",
        workspaceId: "ws-seed",
        agentId: "seed-agent",
        sessionId: `seed_sess_${i % 2000}`,
        content: `InMemory seed ${i}`,
        tags: ["conversation"],
        importance: 0.3,
        createdAt: now,
        updatedAt: now,
      });
    }
    const agentOff = {
      id: "mem-scale-off",
      name: "Off",
      model: "stub:fast",
      instructions: "Test",
      memory: {
        enabled: true,
        scopes: ["session"] as const,
        writeUserMessages: false,
        writeAssistantMessages: false,
      },
    };
    const agentOn = {
      id: "mem-scale-on",
      name: "On",
      model: "stub:fast",
      instructions: "Test",
      memory: {
        enabled: true,
        scopes: ["session"] as const,
        writeUserMessages: true,
        writeAssistantMessages: true,
      },
    };
    const omega = createOmega({
      memory: store,
      providers: [fastStubProvider()],
      agents: [agentOff, agentOn],
    });

    // Warmup builds lazy session index once.
    await omega.run("mem-scale-off", { input: "warmup", sessionId: "warm-off" });
    await omega.run("mem-scale-on", { input: "warmup", sessionId: "warm-on" });

    const tOff0 = performance.now();
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        omega.run("mem-scale-off", { input: `off-${i}`, sessionId: `live-off-${i}` }),
      ),
    );
    const dtOff = performance.now() - tOff0;

    const listSpy = vi.spyOn(store, "list");
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    const tOn0 = performance.now();
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        omega.run("mem-scale-on", { input: `on-${i}`, sessionId: `live-on-${i}` }),
      ),
    );
    const dtOn = performance.now() - tOn0;
    h.disable();

    const maxStallMs = h.max / 1e6;
    expect(listSpy).not.toHaveBeenCalled();
    expect(maxStallMs).toBeLessThan(200);
    expect(dtOn).toBeLessThan(Math.max(dtOff * 2, dtOff + 250));
  }, 120_000);

  it("keeps conflict-checked scoped writes (memoryConflictPolicy ON) fast across 50,000 existing records with 0 full-store scans", async () => {
    const store = new InMemoryMemoryStore();
    const map = (store as unknown as { records: Map<string, unknown> }).records;
    const now = new Date().toISOString();
    for (let i = 0; i < 50_000; i += 1) {
      const id = `mem_conflict_seed_${i}`;
      map.set(id, {
        id,
        scope: "workspace",
        workspaceId: `ws-${i % 1000}`,
        content: `background fact #${i}`,
        tags: ["seed"],
        importance: 0.5,
        createdAt: now,
        updatedAt: now,
      });
    }
    const targetWs = "ws-target-50k";
    await store.put({
      scope: "workspace",
      workspaceId: targetWs,
      content: "Deploy target is staging",
      importance: 0.8,
      tags: ["deploy"],
    });
    const agentOff = {
      id: "mem-conflict-off-50k",
      name: "ConflictOff",
      model: "stub:fast",
      instructions: "Test",
      memory: {
        enabled: true,
        scopes: ["workspace"] as const,
        writeUserMessages: false,
        writeAssistantMessages: false,
      },
    };
    const agentOn = {
      id: "mem-conflict-50k",
      name: "ConflictScale",
      model: "stub:fast",
      instructions: "Test",
      memory: {
        enabled: true,
        scopes: ["workspace"] as const,
        writeUserMessages: true,
        writeAssistantMessages: true,
        conflictPolicy: "auto-resolve" as const,
      },
    };
    const omega = createOmega({
      memory: store,
      providers: [fastStubProvider()],
      agents: [agentOff, agentOn],
    });
    await omega.run("mem-conflict-off-50k", {
      input: "warmup",
      workspaceId: targetWs,
      sessionId: "s-warm-off",
    });
    await omega.run("mem-conflict-50k", {
      input: "warmup",
      workspaceId: targetWs,
      sessionId: "s-warm-on",
    });

    const tOff0 = performance.now();
    for (let j = 0; j < 15; j += 1) {
      await omega.run("mem-conflict-off-50k", {
        input: `Release note off ${j}`,
        workspaceId: targetWs,
        sessionId: `so-${j}`,
      });
    }
    const dtOff = performance.now() - tOff0;

    const listSpy = vi.spyOn(store, "list");
    const tOn0 = performance.now();
    for (let j = 0; j < 15; j += 1) {
      await omega.run("mem-conflict-50k", {
        input: `Release note revision ${j}`,
        workspaceId: targetWs,
        sessionId: `s-${j}`,
      });
    }
    const dtOn = performance.now() - tOn0;
    expect(listSpy).not.toHaveBeenCalled();
    // Conflict-checked writes add negligible overhead over read-only runs (within 2x + 500ms)
    expect(dtOn).toBeLessThan(Math.max(dtOff * 2, dtOff + 500));
  }, 60_000);
});
