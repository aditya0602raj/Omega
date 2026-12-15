import { InMemoryMemoryStore, InMemoryDurableRunStore, type AgentSpec } from "@omega/core";
import { verifiablyDeleteMemories } from "@omega/memory";
import { describe, expect, it } from "vitest";
import { createClearSlashCommand } from "./clear-surface.js";
import { createNewChatSlashCommand } from "./new-chat-surface.js";
import { resolveNewChatResetTarget } from "./new-chat-reset-target.js";
import {
  CHAT_SESSION_METADATA_KEY,
  CHAT_TRANSCRIPT_METADATA_KEY,
  isSessionRecallExcluded,
  markSessionRecallExcluded,
  restoreTranscript,
} from "./session-controls.js";
import { searchChatSessions } from "./session-search.js";
import { resolveTuiSlash } from "./tui/slash.js";

const AGENT: AgentSpec = { id: "chat", name: "Chat", model: "echo", instructions: "Help." };

function capture() {
  const chunks: string[] = [];
  return {
    stdout: {
      write(v: string) {
        chunks.push(v);
        return true;
      },
    },
    text: () => chunks.join(""),
  };
}

describe("chat /clear, /cls, and /new memory policy", () => {
  it("/new rotates session id even on the in-memory-only path while preserving memory", async () => {
    const failingStore = {
      get: async () => undefined,
      create: async () => {
        throw new Error("disk read-only");
      },
      save: async () => {
        throw new Error("disk read-only");
      },
      list: async () => [],
    } as never;
    const target = await resolveNewChatResetTarget({
      store: failingStore,
      agent: AGENT,
      projectId: "proj-1",
      startup: { sessionId: "chat-orig", recordId: "rec-1" },
      live: { sessionId: "chat-orig", recordId: "rec-1" },
    });
    expect(target.kind).toBe("in-memory-only");
    if (target.kind === "in-memory-only") {
      expect(target.sessionId).toBeTruthy();
      expect(target.sessionId).not.toBe("chat-orig");
    }

    const out = capture();
    const cmd = createNewChatSlashCommand({
      io: { stdout: out.stdout },
      json: true,
      resetChat: async () => target,
    });
    await cmd.run("/new --json", {});
    const parsed = JSON.parse(out.text());
    expect(parsed.new.memoryPreserved).toBe(true);
    expect(parsed.new.reset.mode).toBe("in-memory-only");
    expect(parsed.new.reset.sessionId).toBeTruthy();
  });

  it("/clear deletes originating session-scope memories, stamps recallExcludedAt, preserves /resume transcript and workspace/user facts, and excludes cleared session from session search", async () => {
    const sessionStore = new InMemoryDurableRunStore();
    const memoryStore = new InMemoryMemoryStore();
    const rec = await sessionStore.create({
      agent: AGENT,
      input: { input: "", sessionId: "sess-alpha", workspaceId: "proj-1" },
      metadata: {
        [CHAT_SESSION_METADATA_KEY]: "sess-alpha",
        projectId: "proj-1",
        [CHAT_TRANSCRIPT_METADATA_KEY]: [
          { role: "user", content: "My secret passcode is saffron-7741." },
          { role: "assistant", content: "Noted." },
        ],
      },
    });
    await memoryStore.put({
      scope: "session",
      sessionId: "sess-alpha",
      kind: "episodic",
      content: "Session note saffron-7741",
      importance: 0.5,
      tags: ["session"],
    });
    await memoryStore.put({
      scope: "workspace",
      workspaceId: "proj-1",
      kind: "semantic",
      content: "Project fact: uses pnpm",
      importance: 0.5,
      tags: ["project"],
    });
    await memoryStore.put({
      scope: "user",
      ownerId: "u1",
      kind: "semantic",
      content: "User fact: prefers terse replies",
      importance: 0.5,
      tags: ["user"],
    });

    // Before /clear, session search finds saffron-7741
    expect(
      searchChatSessions(await sessionStore.list(), "saffron-7741", { projectId: "proj-1" }).hits,
    ).toHaveLength(1);

    const out = capture();
    const clearCmd = createClearSlashCommand({
      io: { stdout: out.stdout },
      json: true,
      isTty: false,
      clearSessionMemory: async () => {
        const sessionRecs = (await memoryStore.list("session")).filter(
          (r) => r.sessionId === "sess-alpha",
        );
        const ids = sessionRecs.map((r) => r.id);
        const receipts = await verifiablyDeleteMemories(memoryStore, ids, {
          reason: "chat-clear",
          requestedBy: "user",
        });
        const verifiedCount = receipts.filter((r) => r.verified).length;
        const stamped = await markSessionRecallExcluded(sessionStore, rec.id);
        return {
          deletedCount: ids.length,
          verifiedCount,
          failedCount: ids.length - verifiedCount,
          recallExcludedSessionId: "sess-alpha",
          ...(stamped.recallExcludedAt ? { recallExcludedAt: stamped.recallExcludedAt } : {}),
          partial: !stamped.stamped || verifiedCount !== ids.length,
        };
      },
      resetChat: async () =>
        resolveNewChatResetTarget({
          store: sessionStore,
          agent: AGENT,
          projectId: "proj-1",
          startup: { sessionId: "sess-alpha", recordId: rec.id },
          live: { sessionId: "sess-alpha", recordId: rec.id },
        }),
    });

    await clearCmd.run("/clear --json", {});
    const receipt = JSON.parse(out.text()).cleared;
    expect(receipt.sessionMemoryDeleted).toBe(1);
    expect(receipt.sessionMemoryVerified).toBe(1);
    expect(receipt.recallExcludedSessionId).toBe("sess-alpha");
    expect(receipt.recallExcludedAt).toBeTruthy();
    expect(receipt.partial).toBeUndefined();

    // Session-scope memory deleted; workspace & user facts remain intact
    expect(
      (await memoryStore.list("session")).filter((r) => r.sessionId === "sess-alpha"),
    ).toHaveLength(0);
    expect(
      (await memoryStore.list("workspace")).filter((r) => r.workspaceId === "proj-1"),
    ).toHaveLength(1);
    expect((await memoryStore.list("user")).filter((r) => r.ownerId === "u1")).toHaveLength(1);

    // Session search now excludes the cleared session, while /resume still reloads its full transcript
    const updated = await sessionStore.get(rec.id);
    expect(updated).toBeDefined();
    expect(isSessionRecallExcluded(updated!)).toBe(true);
    expect(restoreTranscript(updated!)).toHaveLength(2);
    expect(
      searchChatSessions(await sessionStore.list(), "saffron-7741", { projectId: "proj-1" }).hits,
    ).toHaveLength(0);
  });

  it("sets partial:true and never claims forgotten on in-memory-only /clear, and keeps /cls & /clear screen display-only in both line mode and TUI", async () => {
    const out = capture();
    let clearMemCalled = 0;
    const cmd = createClearSlashCommand({
      io: { stdout: out.stdout },
      json: false,
      isTty: false,
      clearSessionMemory: async () => {
        clearMemCalled += 1;
        return { deletedCount: 0, verifiedCount: 0, failedCount: 0, partial: true };
      },
      resetChat: async () => ({
        kind: "in-memory-only",
        sessionId: "chat-rot-1",
        reason: "session_record_unavailable",
      }),
    });

    await cmd.run("/cls", {});
    await cmd.run("/clear screen", {});
    expect(clearMemCalled).toBe(0);

    await cmd.run("/clear", {});
    expect(clearMemCalled).toBe(1);
    expect(out.text().toLowerCase()).not.toContain("forgotten");
    expect(out.text().toLowerCase()).toContain("partial");

    // TUI routing: /cls and /clear screen stay display-only; /clear and /clear context route to clearSession
    expect(resolveTuiSlash("/cls")).toEqual({ kind: "clear", command: "/cls" });
    expect(resolveTuiSlash("/clear screen")).toEqual({ kind: "clear" });
    expect(resolveTuiSlash("/clear")).toEqual({ kind: "clearSession", command: "/clear" });
    expect(resolveTuiSlash("/clear context")).toEqual({
      kind: "clearSession",
      command: "/clear context",
    });
  });
});
