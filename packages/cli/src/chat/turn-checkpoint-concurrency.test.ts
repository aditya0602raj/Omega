import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileMemoryStore, InMemoryDurableRunStore, type MemoryStore } from "@omega/core";
import { describe, expect, it } from "vitest";
import { checkpointCompletedTurn } from "./turn-checkpoint.js";

const TEST_AGENT = { id: "agent-1", name: "Test Agent", model: "mock", instructions: "Be helpful." };

describe("checkpointCompletedTurn concurrency and busy-project resilience", () => {
  it("persists all concurrent shared-project turns without silent loss", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-mem-conc-"));
    try {
      const storePath = path.join(dir, "chat-memory.json");
      const sessionStore = new InMemoryDurableRunStore();
      const count = 20;
      const results = await Promise.all(
        Array.from({ length: count }, async (_, i) => {
          const memory = new FileMemoryStore(storePath);
          const sessionRecord = await sessionStore.create({
            agent: TEST_AGENT,
            input: { input: `turn-${i}`, sessionId: `sess-${i}`, workspaceId: "proj-shared" },
            metadata: { chatSessionId: `sess-${i}` }
          });
          return checkpointCompletedTurn({
            history: [],
            sessionStore,
            sessionRecordId: sessionRecord.id,
            memory,
            agentId: "agent-1",
            projectId: "proj-shared",
            sessionId: `sess-${i}`,
            runId: `run-${i}`,
            transcriptUserContent: `Team note: tag-${i} is VALUE_${i}`,
            userInputForMemory: `Team note: tag-${i} is VALUE_${i}`,
            assistantContent: `Ack ${i}`
          });
        })
      );
      expect(results.every((r) => r.memoryRecorded)).toBe(true);
      const reader = new FileMemoryStore(storePath);
      const records = await reader.list("workspace");
      const contents = new Set(records.map((r) => r.content));
      for (let i = 0; i < count; i += 1) {
        expect(contents.has(`Team note: tag-${i} is VALUE_${i}`)).toBe(true);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries transient MEMORY_LOCK_TIMEOUT and surfaces a warning when persistently busy", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const rec1 = await sessionStore.create({
      agent: TEST_AGENT,
      input: { input: "hi", sessionId: "s1", workspaceId: "proj" },
      metadata: { chatSessionId: "s1" }
    });
    let attempts = 0;
    const flakyMemory = {
      put: async (entry: Parameters<MemoryStore["put"]>[0]) => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error("busy"), { code: "MEMORY_LOCK_TIMEOUT" });
        }
        return {
          ...entry,
          id: "mem-1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
      },
      list: async () => [],
      delete: async () => false,
      search: async () => []
    } as unknown as MemoryStore;

    const ok = await checkpointCompletedTurn({
      history: [],
      sessionStore,
      sessionRecordId: rec1.id,
      memory: flakyMemory,
      agentId: "agent-1",
      projectId: "proj",
      sessionId: "s1",
      runId: "r1",
      transcriptUserContent: "fact 1",
      userInputForMemory: "fact 1",
      assistantContent: "ok"
    });
    expect(ok.memoryRecorded).toBe(true);
    expect(ok.memoryWarning).toBeUndefined();
    expect(attempts).toBe(3);

    const rec2 = await sessionStore.create({
      agent: TEST_AGENT,
      input: { input: "hi", sessionId: "s2", workspaceId: "proj" },
      metadata: { chatSessionId: "s2" }
    });
    const busyMemory = {
      put: async () => {
        throw Object.assign(new Error("busy"), { code: "MEMORY_LOCK_TIMEOUT" });
      },
      list: async () => [],
      delete: async () => false,
      search: async () => []
    } as unknown as MemoryStore;

    const failed = await checkpointCompletedTurn({
      history: [],
      sessionStore,
      sessionRecordId: rec2.id,
      memory: busyMemory,
      agentId: "agent-1",
      projectId: "proj",
      sessionId: "s2",
      runId: "r2",
      transcriptUserContent: "fact 2",
      userInputForMemory: "fact 2",
      assistantContent: "ok"
    });
    expect(failed.memoryRecorded).toBe(false);
    expect(failed.memoryWarning).toBe("not saved to project memory: the project is busy");
  });
});
