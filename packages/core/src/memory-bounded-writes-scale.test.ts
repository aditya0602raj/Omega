import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createTenantScopedMemoryStore } from "@omega/memory";
import type { ConversationFactWriter } from "@omega/memory/ingest";
import {
  FileMemoryStore,
  InMemoryMemoryStore,
  MemoryScopeError,
  renderContextPack,
} from "@omega/memory/stores";
import { describe, expect, it, vi } from "vitest";
import { assembleContextPack } from "./contexts.js";
import { createOmega } from "./framework.js";
import { ProviderRegistry } from "./models.js";
import { OmegaRuntime, persistAutomaticConversationMemoryRecord } from "./runtime.js";
import { NoopSandbox } from "./sandbox.js";
import { SqliteMemoryStore } from "./sqlite.js";
import { InMemoryTraceSink } from "./index.js";
import type {
  AgentSpec,
  MemoryConnector,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemorySearchResult,
  MemoryStore,
  ModelProvider,
  RuntimeContext,
} from "./types.js";

const FIND_LIVE_SYMBOL = Symbol.for("omega.memory.findLive");

type BoundedFindLive = (query: {
  readonly scope?: MemoryScope;
  readonly sessionId?: string;
  readonly content?: string;
  readonly trimmedContent?: string;
  readonly hasSessionDigest?: boolean;
  readonly ids?: readonly string[];
  readonly identity?: Record<string, unknown>;
  readonly allTenants?: boolean;
  readonly limit?: number;
}) => Promise<MemoryRecord[]>;

function findLiveOf(store: object): BoundedFindLive {
  const fn = (store as Record<symbol, unknown>)[FIND_LIVE_SYMBOL];
  expect(typeof fn).toBe("function");
  return (query) => (fn as BoundedFindLive).call(store, query);
}

function fastStubProvider(delayMs = 0): ModelProvider {
  return {
    id: "stub:fast",
    supports: ["text"],
    async generate(req) {
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs + Math.floor(Math.random() * 15)));
      }
      const last = req.messages[req.messages.length - 1]?.content ?? "";
      return {
        content: `ack:${typeof last === "string" ? last.slice(0, 32) : "ok"}`,
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      };
    },
  };
}

describe("bounded candidate lookup for automatic conversation write-hold", () => {
  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: never calls memory.list for write-hold evaluation and dedupes direct trimmed tool writes and owner-bound metadata.sessionId",
    async (kind) => {
      const dir = mkdtempSync(join(tmpdir(), `omega-bounded-dedupe-${kind}-`));
      const store =
        kind === "in-memory"
          ? new InMemoryMemoryStore()
          : kind === "file"
            ? new FileMemoryStore(join(dir, "mem.json"))
            : await SqliteMemoryStore.open(join(dir, "mem.sqlite"));
      try {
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

        const omega = createOmega({
          memory: store,
          providers: [fastStubProvider(), toolCallingProvider],
          agents: [
            {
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
            },
            {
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
            },
          ],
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

        // Warmup once so periodic decay maintenance is not due during the spied runs.
        await omega.run("agent-owner", {
          input: "warmup",
          sessionId: "sess-warmup",
          userId: "user-warm",
          workspaceId: "ws-1",
        });

        // Trimmed user turn matches same-run workspace write with metadata.sessionId with 0 store.list calls.
        const listSpy = vi.spyOn(store, "list");
        await omega.run("agent-dedupe", {
          input: "  Remember this deploy window  ",
          sessionId: "sess-1",
          userId: "user-1",
          workspaceId: "ws-1",
        });
        expect(listSpy).not.toHaveBeenCalled();

        listSpy.mockRestore();
        const afterRun1 = await store.list();
        expect(
          afterRun1.filter((r) => r.content.trim() === "Remember this deploy window"),
        ).toHaveLength(1);

        // Repeated owner-bound turn in the same session dedupes without calling list.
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
        if ("close" in store && typeof store.close === "function") await store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: indexes empty-string sessionId with own-field precedence and holds automatic writes without duplicating",
    async (kind) => {
      const dir = mkdtempSync(join(tmpdir(), `omega-bounded-empty-sid-${kind}-`));
      const store =
        kind === "in-memory"
          ? new InMemoryMemoryStore()
          : kind === "file"
            ? new FileMemoryStore(join(dir, "mem.json"))
            : await SqliteMemoryStore.open(join(dir, "mem.sqlite"));
      try {
        const findLive = findLiveOf(store);
        const ownEmpty = await store.put({
          scope: "agent",
          agentId: "agent-empty-direct",
          sessionId: "",
          content: "empty-own-session",
          tags: [],
          importance: 0.5,
        });
        const metaEmpty = await store.put({
          scope: "user",
          ownerId: "user-empty",
          content: "empty-meta-session",
          tags: [],
          importance: 0.5,
          metadata: { sessionId: "" },
        });
        const ownEmptyBeatsMeta = await store.put({
          scope: "agent",
          agentId: "agent-empty-direct",
          sessionId: "",
          content: "empty-own-beats-meta",
          tags: [],
          importance: 0.5,
          metadata: { sessionId: "other-session" },
        });
        await store.put({
          scope: "agent",
          agentId: "agent-empty-direct",
          content: "missing-session",
          tags: [],
          importance: 0.5,
        });
        await store.put({
          scope: "user",
          ownerId: "user-empty",
          content: "empty-metadata-no-session",
          tags: [],
          importance: 0.5,
          metadata: {},
        });
        await store.put({
          scope: "agent",
          agentId: "agent-empty-direct",
          sessionId: "non-empty-session",
          content: "non-empty-session-content",
          tags: [],
          importance: 0.5,
        });

        const sessionOf = (record: MemoryRecord): unknown => {
          if (
            Object.prototype.hasOwnProperty.call(record, "sessionId") &&
            record.sessionId !== undefined &&
            record.sessionId !== null
          ) {
            return record.sessionId;
          }
          const meta = record.metadata;
          return meta !== null &&
            typeof meta === "object" &&
            Object.prototype.hasOwnProperty.call(meta, "sessionId")
            ? (meta as Record<string, unknown>).sessionId
            : undefined;
        };

        const listEmptyIds = (await store.list())
          .filter((r) => sessionOf(r) === "")
          .map((r) => r.id)
          .sort();
        const foundEmptyIds = (await findLive({ sessionId: "" })).map((r) => r.id).sort();
        expect(listEmptyIds).toEqual([ownEmpty.id, metaEmpty.id, ownEmptyBeatsMeta.id].sort());
        expect(foundEmptyIds).toEqual(listEmptyIds);

        expect(
          (await findLive({ sessionId: "", trimmedContent: "empty-own-session" })).map((r) => r.id),
        ).toEqual([ownEmpty.id]);
        expect(
          (await findLive({ scope: "user", sessionId: "", content: "empty-meta-session" })).map(
            (r) => r.id,
          ),
        ).toEqual([metaEmpty.id]);
        expect(
          (
            await findLive({
              scope: "agent",
              sessionId: "",
              content: "empty-own-beats-meta",
            })
          ).map((r) => r.id),
        ).toEqual([ownEmptyBeatsMeta.id]);

        // Own empty sessionId takes precedence over metadata.sessionId = "other-session".
        expect(await findLive({ sessionId: "other-session" })).toEqual([]);

        // Delete removes empty-session records cleanly from the bounded index.
        expect(await store.delete(ownEmpty.id)).toBe(true);
        expect(await findLive({ sessionId: "", trimmedContent: "empty-own-session" })).toEqual([]);
        expect((await findLive({ sessionId: "" })).map((r) => r.id).sort()).toEqual(
          [metaEmpty.id, ownEmptyBeatsMeta.id].sort(),
        );

        // Update on stores supporting update() keeps empty-session index consistent.
        if ("update" in store && typeof store.update === "function") {
          await store.update(ownEmptyBeatsMeta.id, { content: "empty-own-beats-meta-v2" });
          expect(await findLive({ sessionId: "", content: "empty-own-beats-meta" })).toEqual([]);
          expect(
            (await findLive({ sessionId: "", content: "empty-own-beats-meta-v2" })).map(
              (r) => r.id,
            ),
          ).toEqual([ownEmptyBeatsMeta.id]);
        }

        // End-to-end automaticConversationWriteHeld with sessionId: "" does not duplicate.
        const toolCallingProvider: ModelProvider = {
          id: "stub:empty-tool",
          supports: ["text", "tools"],
          async generate(req) {
            const hasToolResult = req.messages.some((m) => m.role === "tool");
            if (!hasToolResult) {
              return {
                content: "",
                finishReason: "tool_calls",
                toolCalls: [
                  {
                    id: "tc-empty-1",
                    name: "direct_remember_empty",
                    arguments: { text: "empty-session-trimmed-fact" },
                  },
                ],
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            }
            return {
              content: "Empty session noted!",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        };

        const omega = createOmega({
          memory: store,
          providers: [fastStubProvider(), toolCallingProvider],
          agents: [
            {
              id: "agent-empty-own",
              name: "Empty Own Session Agent",
              model: "stub:fast",
              instructions: "Test",
              memory: {
                enabled: true,
                scopes: ["agent"] as const,
                writeUserMessages: true,
                writeAssistantMessages: true,
              },
            },
            {
              id: "agent-empty-owner",
              name: "Empty Owner Agent",
              model: "stub:fast",
              instructions: "Test",
              memory: {
                enabled: true,
                scopes: ["user"] as const,
                writeUserMessages: true,
                writeAssistantMessages: true,
              },
            },
            {
              id: "agent-empty-tool",
              name: "Empty Tool Agent",
              model: "stub:empty-tool",
              instructions: "Test",
              tools: ["direct_remember_empty"],
              memory: {
                enabled: true,
                scopes: ["user", "agent", "workspace"] as const,
                writeUserMessages: true,
                writeAssistantMessages: true,
              },
            },
          ],
          tools: [
            {
              name: "direct_remember_empty",
              description: "Writes directly to store.put with empty sessionId metadata",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
              async execute(raw, ctx) {
                const { text } = raw as { text: string };
                await store.put({
                  scope: "workspace",
                  agentId: "agent-empty-tool",
                  workspaceId: "ws-empty",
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

        // Warmup so periodic decay maintenance is not triggered during spied runs.
        await omega.run("agent-empty-own", {
          input: "warmup-empty",
          sessionId: "warmup-sid",
        });

        // A record with missing sessionId must NOT hold an automatic write for sessionId: "".
        await store.put({
          scope: "agent",
          agentId: "agent-empty-own",
          content: "missing-session-does-not-hold",
          tags: ["conversation"],
          importance: 0.3,
        });
        await omega.run("agent-empty-own", {
          input: "missing-session-does-not-hold",
          sessionId: "",
        });
        const afterMissingCheck = (await store.list("agent")).filter(
          (r) => r.content === "missing-session-does-not-hold",
        );
        expect(afterMissingCheck).toHaveLength(2);
        expect(afterMissingCheck.filter((r) => sessionOf(r) === "")).toHaveLength(1);

        // Repeated agent-scope automatic write with own sessionId: "" must hold (0 list calls, no duplicates).
        const listSpy = vi.spyOn(store, "list");
        await omega.run("agent-empty-own", {
          input: "repeat-empty-own-scope",
          sessionId: "",
        });
        await omega.run("agent-empty-own", {
          input: "repeat-empty-own-scope",
          sessionId: "",
        });
        // Repeated owner-bound user-scope automatic write with metadata.sessionId: "".
        await omega.run("agent-empty-owner", {
          input: "repeat-empty-owner-scope",
          sessionId: "",
          userId: "user-empty",
          workspaceId: "ws-empty",
        });
        await omega.run("agent-empty-owner", {
          input: "repeat-empty-owner-scope",
          sessionId: "",
          userId: "user-empty",
          workspaceId: "ws-empty",
        });
        // Same-run trimmed workspace tool write with metadata.sessionId === "".
        await omega.run("agent-empty-tool", {
          input: "  empty-session-trimmed-fact  ",
          sessionId: "",
          userId: "user-empty",
          workspaceId: "ws-empty",
        });
        expect(listSpy).not.toHaveBeenCalled();
        listSpy.mockRestore();

        const allAfter = await store.list();
        expect(
          allAfter.filter((r) => r.scope === "agent" && r.content === "repeat-empty-own-scope"),
        ).toHaveLength(1);
        expect(
          allAfter.filter((r) => r.scope === "user" && r.content === "repeat-empty-owner-scope"),
        ).toHaveLength(1);
        expect(
          allAfter.filter((r) => r.content.trim() === "empty-session-trimmed-fact"),
        ).toHaveLength(1);
      } finally {
        if ("close" in store && typeof store.close === "function") await store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("handles expiration past 16 stale copies, same-run delete/update invalidation, and multi-tenant isolation", async () => {
    const store = new InMemoryMemoryStore({ tenancy: "multi-tenant" });
    const expiredAt = new Date(Date.now() - 60_000).toISOString();

    // Seed 20 expired copies for org-a so any pre-expiry cap like limit=16 would miss a live copy after them.
    for (let i = 0; i < 20; i += 1) {
      await store.put({
        scope: "session",
        orgId: "org-a",
        ownerId: "user-a",
        workspaceId: "ws-a",
        agentId: "agent-iso",
        sessionId: "sess-exp",
        content: "expiring note",
        tags: ["conversation"],
        importance: 0.5,
        metadata: { expiresAt: expiredAt },
      });
    }

    // Seed a live copy in org-b with the same sessionId and text: must NEVER hold org-a's write.
    await store.put({
      scope: "session",
      orgId: "org-b",
      ownerId: "user-a",
      workspaceId: "ws-a",
      agentId: "agent-iso",
      sessionId: "sess-exp",
      content: "expiring note",
      tags: ["conversation"],
      importance: 0.5,
    });

    const omega = createOmega({
      memory: store,
      providers: [fastStubProvider()],
      agents: [
        {
          id: "agent-iso",
          name: "Iso Agent",
          model: "stub:fast",
          instructions: "Test",
          memory: {
            enabled: true,
            scopes: ["session"] as const,
            writeUserMessages: true,
            writeAssistantMessages: false,
          },
        },
      ],
    });

    // Warmup once so decay maintenance is not due during the spied runs.
    await omega.run("agent-iso", {
      input: "warmup",
      sessionId: "sess-warm",
      orgId: "org-a",
      userId: "user-a",
      workspaceId: "ws-a",
    });

    const listSpy = vi.spyOn(store, "list");

    // Run 1 for org-a: 20 expired org-a copies + 1 live org-b copy must NOT hold org-a's write.
    await omega.run("agent-iso", {
      input: "expiring note",
      sessionId: "sess-exp",
      orgId: "org-a",
      userId: "user-a",
      workspaceId: "ws-a",
    });
    expect(listSpy).not.toHaveBeenCalled();

    // Run 2 for org-a: the live org-a record (after 20 expired copies) MUST hold the duplicate write.
    await omega.run("agent-iso", {
      input: "expiring note",
      sessionId: "sess-exp",
      orgId: "org-a",
      userId: "user-a",
      workspaceId: "ws-a",
    });
    expect(listSpy).not.toHaveBeenCalled();
    listSpy.mockRestore();

    const orgARecords = await store.list("session", {
      identity: {
        orgId: "org-a",
        ownerId: "user-a",
        workspaceId: "ws-a",
        agentId: "agent-iso",
        sessionId: "sess-exp",
      },
    });
    const liveOrgA = orgARecords.filter(
      (r) => r.metadata?.expiresAt === undefined && r.content === "expiring note",
    );
    expect(liveOrgA).toHaveLength(1);

    // Same-run tool writes then deletes the record: automatic write must NOT be held by a stale cache.
    const delStore = new InMemoryMemoryStore();
    const delProvider: ModelProvider = {
      id: "stub:write-then-delete",
      supports: ["text", "tools"],
      async generate(req) {
        if (!req.messages.some((m) => m.role === "tool")) {
          return {
            content: "",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "tc-del", name: "write_and_delete", arguments: { text: "ephemeral turn" } },
            ],
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        }
        return {
          content: "done",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    };
    const delOmega = createOmega({
      memory: delStore,
      providers: [delProvider],
      agents: [
        {
          id: "agent-del",
          name: "Delete Agent",
          model: "stub:write-then-delete",
          instructions: "Test",
          tools: ["write_and_delete"],
          memory: {
            enabled: true,
            scopes: ["session", "workspace"] as const,
            writeUserMessages: true,
            writeAssistantMessages: false,
          },
        },
      ],
      tools: [
        {
          name: "write_and_delete",
          description: "Writes then immediately deletes",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
          async execute(raw, ctx) {
            const { text } = raw as { text: string };
            const written = await delStore.put({
              scope: "workspace",
              agentId: "agent-del",
              workspaceId: "ws-del",
              content: text,
              tags: [],
              importance: 0.5,
              metadata: { sessionId: ctx.sessionId },
            });
            await delStore.delete(written.id);
            return { deleted: true };
          },
        },
      ],
    });
    await delOmega.run("agent-del", {
      input: "warmup",
      sessionId: "sess-del-warm",
      workspaceId: "ws-del",
    });
    const delListSpy = vi.spyOn(delStore, "list");
    await delOmega.run("agent-del", {
      input: "ephemeral turn",
      sessionId: "sess-del",
      workspaceId: "ws-del",
    });
    expect(delListSpy).not.toHaveBeenCalled();
    delListSpy.mockRestore();
    const surviving = await delStore.list();
    expect(surviving.filter((r) => r.content === "ephemeral turn")).toHaveLength(1);
  });

  it("keeps bounded index consistent across update, delete, restoreSnapshot clear, importPortableState, and direct clear", async () => {
    const store = new InMemoryMemoryStore();
    const emptySnapshot = await store.exportSnapshot();
    const rec = await store.put({
      scope: "user",
      ownerId: "ada",
      content: "initial preference",
      tags: [],
      importance: 0.6,
      metadata: { sessionId: "s-1" },
    });
    const findLive = findLiveOf(store);

    // Warm the index and verify cached lookup avoids scanning records.values().
    expect(
      (
        await findLive({
          sessionId: "s-1",
          content: "initial preference",
          identity: { ownerId: "ada" },
        })
      ).map((r) => r.id),
    ).toEqual([rec.id]);
    const valuesSpy = vi.spyOn(
      (store as unknown as { records: Map<string, MemoryRecord> }).records,
      "values",
    );
    expect(
      (
        await findLive({
          sessionId: "s-1",
          trimmedContent: "initial preference",
          identity: { ownerId: "ada" },
        })
      ).map((r) => r.id),
    ).toEqual([rec.id]);
    expect(valuesSpy).not.toHaveBeenCalled();

    // Update content and metadata.sessionId: old keys vanish immediately, new keys match immediately without full rebuild.
    await store.update(rec.id, { content: "updated preference", metadata: { sessionId: "s-2" } });
    expect(
      await findLive({
        sessionId: "s-1",
        content: "initial preference",
        identity: { ownerId: "ada" },
      }),
    ).toEqual([]);
    expect(
      (
        await findLive({
          sessionId: "s-2",
          content: "updated preference",
          identity: { ownerId: "ada" },
        })
      ).map((r) => r.id),
    ).toEqual([rec.id]);
    expect(valuesSpy).not.toHaveBeenCalled();

    // Delete: record vanishes immediately without full rebuild.
    await store.delete(rec.id);
    expect(
      await findLive({
        sessionId: "s-2",
        content: "updated preference",
        identity: { ownerId: "ada" },
      }),
    ).toEqual([]);
    expect(valuesSpy).not.toHaveBeenCalled();
    valuesSpy.mockRestore();

    // Snapshot restore back to empty clears the index cleanly.
    const rec2 = await store.put({
      scope: "session",
      sessionId: "s-3",
      content: "before restore",
      tags: [],
      importance: 0.5,
    });
    expect(
      (
        await findLive({
          sessionId: "s-3",
          content: "before restore",
          identity: { sessionId: "s-3" },
        })
      ).map((r) => r.id),
    ).toEqual([rec2.id]);
    await store.restoreSnapshot(emptySnapshot);
    expect(
      await findLive({
        sessionId: "s-3",
        content: "before restore",
        identity: { sessionId: "s-3" },
      }),
    ).toEqual([]);

    // Direct map clear invalidates via size check so stale records never leak.
    const rec3 = await store.put({
      scope: "session",
      sessionId: "s-4",
      content: "before clear",
      tags: [],
      importance: 0.5,
    });
    expect(
      (
        await findLive({
          sessionId: "s-4",
          content: "before clear",
          identity: { sessionId: "s-4" },
        })
      ).map((r) => r.id),
    ).toEqual([rec3.id]);
    (store as unknown as { records: Map<string, MemoryRecord> }).records.clear();
    expect(
      await findLive({ sessionId: "s-4", content: "before clear", identity: { sessionId: "s-4" } }),
    ).toEqual([]);

    // FileMemoryStore update/delete invalidation.
    const dir = mkdtempSync(join(tmpdir(), "omega-file-index-"));
    try {
      const fileStore = new FileMemoryStore(join(dir, "mem.json"));
      const fileFindLive = findLiveOf(fileStore);
      const fRec = await fileStore.put({
        scope: "session",
        sessionId: "fs-1",
        content: "file v1",
        tags: [],
        importance: 0.5,
      });
      expect(
        (
          await fileFindLive({
            sessionId: "fs-1",
            content: "file v1",
            identity: { sessionId: "fs-1" },
          })
        ).map((r) => r.id),
      ).toEqual([fRec.id]);
      await fileStore.update(fRec.id, { content: "file v2" });
      expect(
        await fileFindLive({
          sessionId: "fs-1",
          content: "file v1",
          identity: { sessionId: "fs-1" },
        }),
      ).toEqual([]);
      expect(
        (
          await fileFindLive({
            sessionId: "fs-1",
            content: "file v2",
            identity: { sessionId: "fs-1" },
          })
        ).map((r) => r.id),
      ).toEqual([fRec.id]);
      await fileStore.delete(fRec.id);
      expect(
        await fileFindLive({
          sessionId: "fs-1",
          content: "file v2",
          identity: { sessionId: "fs-1" },
        }),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses non-primitive boundary values on findLive and falls back cleanly for custom MemoryStore implementations", async () => {
    const store = new InMemoryMemoryStore({ tenancy: "multi-tenant" });
    const findLive = findLiveOf(store);
    for (const bad of [new String("s1"), ["s1"], { toJSON: () => "s1" }]) {
      await expect(
        findLive({ sessionId: bad as unknown as string, identity: { orgId: "acme" } }),
      ).rejects.toThrow(TypeError);
      await expect(
        findLive({ scope: bad as unknown as MemoryScope, identity: { orgId: "acme" } }),
      ).rejects.toThrow(MemoryScopeError);
      await expect(findLive({ identity: { orgId: "acme", ownerId: bad } })).rejects.toThrow(
        MemoryScopeError,
      );
    }

    // Custom MemoryStore without findLive symbol falls back to memory.list() and preserves exact write-hold dedupe.
    const backing: MemoryRecord[] = [];
    let listCalls = 0;
    const customStore: MemoryStore = {
      async put(rec) {
        const now = new Date().toISOString();
        const saved: MemoryRecord = {
          ...rec,
          id: `custom_${backing.length + 1}`,
          createdAt: now,
          updatedAt: now,
        };
        backing.push(saved);
        return saved;
      },
      async search(_q: MemoryQuery): Promise<MemorySearchResult[]> {
        return [];
      },
      async list(scope) {
        listCalls += 1;
        return scope === undefined ? [...backing] : backing.filter((r) => r.scope === scope);
      },
      async delete(id) {
        const idx = backing.findIndex((r) => r.id === id);
        if (idx === -1) return false;
        backing.splice(idx, 1);
        return true;
      },
    };
    const omega = createOmega({
      memory: customStore,
      providers: [fastStubProvider()],
      agents: [
        {
          id: "agent-custom",
          name: "Custom Store Agent",
          model: "stub:fast",
          instructions: "Test",
          memory: {
            enabled: true,
            scopes: ["session"] as const,
            writeUserMessages: true,
            writeAssistantMessages: true,
          },
        },
      ],
    });
    await omega.run("agent-custom", { input: "repeat me", sessionId: "custom-s1" });
    await omega.run("agent-custom", { input: "repeat me", sessionId: "custom-s1" });
    expect(listCalls).toBeGreaterThan(0);
    expect(backing.filter((r) => r.content === "repeat me")).toHaveLength(1);
  });

  it("evaluates bounded candidates in O(1) even when all 50,000 records belong to a single session", async () => {
    const store = new InMemoryMemoryStore();
    const map = (store as unknown as { records: Map<string, unknown> }).records;
    const now = new Date().toISOString();
    for (let i = 0; i < 50_000; i += 1) {
      const id = `single_sess_${i}`;
      map.set(id, {
        id,
        scope: "session",
        ownerId: "seed-user",
        workspaceId: "ws-seed",
        agentId: "seed-agent",
        sessionId: "mega-single-session",
        content: `Single session note ${i}`,
        tags: ["conversation"],
        importance: 0.3,
        createdAt: now,
        updatedAt: now,
      });
    }
    const findLive = findLiveOf(store);
    // Warm lazy index once.
    const singleIdentity = {
      ownerId: "seed-user",
      workspaceId: "ws-seed",
      agentId: "seed-agent",
      sessionId: "mega-single-session",
    };
    const first = await findLive({
      scope: "session",
      sessionId: "mega-single-session",
      content: "Single session note 49999",
      identity: singleIdentity,
    });
    expect(first).toHaveLength(1);

    const valuesSpy = vi.spyOn(
      (store as unknown as { records: Map<string, unknown> }).records,
      "values",
    );
    const t0 = performance.now();
    for (let i = 0; i < 500; i += 1) {
      const hit = await findLive({
        sessionId: "mega-single-session",
        trimmedContent: `Single session note ${(i * 97) % 50_000}`,
        identity: singleIdentity,
      });
      expect(hit).toHaveLength(1);
    }
    const elapsedMs = performance.now() - t0;
    expect(valuesSpy).not.toHaveBeenCalled();
    expect(elapsedMs).toBeLessThan(200);
    valuesSpy.mockRestore();
  });

  it("completes 100 concurrent runs on a 50k-record SQLite store with durable writes on, zero store.list calls, indexed lookup plan, and bounded event-loop stall", async () => {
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
      insert.run(
        `seed_${i}`,
        "episodic",
        "session",
        "seed-user",
        null,
        "ws-seed",
        "seed-agent",
        `seed_sess_${i % 2000}`,
        `Seed record number ${i} for scale test`,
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
      const omega = createOmega({
        memory: store,
        providers: [fastStubProvider(15)],
        agents: [
          {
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
          },
          {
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
          },
        ],
      });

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

      const p99StallMs = h.percentile(99) / 1e6;
      const maxStallMs = h.max / 1e6;
      // Structural proof that bounded session/provenance lookup uses indexes rather than scanning 50k rows.
      const db = (store as unknown as { db: { prepare: (sql: string) => { all: (...a: unknown[]) => { detail?: string }[] } } }).db;
      const planRows = db.prepare(
        "EXPLAIN QUERY PLAN " +
        "SELECT * FROM omega_memory WHERE session_id = ? " +
        "UNION ALL " +
        "SELECT * FROM omega_memory WHERE json_extract(metadata_json, '$.sessionId') = ? AND session_id IS NULL " +
        "UNION ALL " +
        "SELECT * FROM omega_memory WHERE json_extract(metadata_json, '$.source.sessionId') = ? AND session_id IS NULL AND json_extract(metadata_json, '$.sessionId') IS NULL"
      ).all("live-on-0", "live-on-0", "live-on-0");
      const planText = planRows.map((row) => String(row.detail ?? "")).join("\n");
      expect(planText).toContain("USING INDEX");
      expect(planText).not.toMatch(/SCAN omega_memory\b/);

      expect(listSpy).not.toHaveBeenCalled();
      // Guard against catastrophic O(N^2) event-loop stalls without flaking on single-sample GC/CI jitter.
      expect(p99StallMs).toBeLessThan(500);
      expect(maxStallMs).toBeLessThan(2_000);
      // 200 durable commits (100 user + 100 assistant) stay bounded well below O(N^2) full-table scan cost.
      expect(dtOn).toBeLessThan(Math.max(dtOff * 2, dtOff + 5_000));
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("completes 100 concurrent runs on a 50k-record InMemory store with writes on within 2x of writes off and <200ms stall", async () => {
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
    // Isolate automatic write-hold and write evaluation from InMemoryMemoryStore.search's full-map recall pass.
    const searchSpy = vi.spyOn(store, "search").mockResolvedValue([]);
    try {
      const omega = createOmega({
        memory: store,
        providers: [fastStubProvider(15)],
        agents: [
          {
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
          },
          {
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
          },
        ],
      });

      // Warmup builds lazy bounded index once.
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
    } finally {
      searchSpy.mockRestore();
    }
  }, 30_000);

  it("re-checks record expiration after awaited findLive resolves so a record expiring in flight does not suppress a new write", async () => {
    const store = new InMemoryMemoryStore();
    const omega = createOmega({
      memory: store,
      providers: [fastStubProvider(0)],
      agents: [
        {
          id: "agent-expire-inflight",
          name: "Expire Inflight",
          model: "stub:fast",
          instructions: "Test",
          memory: {
            enabled: true,
            scopes: ["session"] as const,
            writeUserMessages: true,
            writeAssistantMessages: false,
          },
        },
      ],
    });
    // Warmup once so decay maintenance is not due during the spied run.
    await omega.run("agent-expire-inflight", { input: "warmup", sessionId: "sess-warm-exp" });

    const sessionId = "sess-expire-inflight";
    const text = "expiring while findLive awaits";
    const expiresAtMs = Date.now() + 200;
    await store.put({
      scope: "session",
      agentId: "agent-expire-inflight",
      sessionId,
      content: text,
      tags: ["conversation"],
      importance: 0.3,
      metadata: { expiresAt: new Date(expiresAtMs).toISOString() },
    });

    const originalFindLive = findLiveOf(store);
    let releaseLookup!: () => void;
    let lookupStarted!: () => void;
    const lookupStartedPromise = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let intercepted = false;
    Object.defineProperty(store, FIND_LIVE_SYMBOL, {
      configurable: true,
      value: async (query: Parameters<BoundedFindLive>[0]) => {
        const result = await originalFindLive(query);
        if (!intercepted && query.sessionId === sessionId) {
          intercepted = true;
          lookupStarted();
          await gate;
        }
        return result;
      },
    });

    const listSpy = vi.spyOn(store, "list");
    const runPromise = omega.run("agent-expire-inflight", {
      input: text,
      sessionId,
    });
    await lookupStartedPromise;
    // Wait until after expiresAtMs while the awaited findLive promise is still pending.
    while (Date.now() <= expiresAtMs + 15) {
      await new Promise((r) => setTimeout(r, 10));
    }
    releaseLookup();
    await runPromise;

    expect(listSpy).not.toHaveBeenCalled();
    const all = await store.list("session");
    const matching = all.filter((r) => r.sessionId === sessionId && r.content === text);
    expect(matching).toHaveLength(2);
  });

  it("preserves SQLite default FULL synchronous durability on file-backed stores", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-sqlite-sync-"));
    const dbPath = join(dir, "durability.sqlite");
    const store = await SqliteMemoryStore.open(dbPath);
    try {
      const db = (store as unknown as { db: DatabaseSync }).db;
      const row = db.prepare("PRAGMA synchronous").get() as { synchronous: number };
      expect(row.synchronous).toBe(2);
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: tenant-scoped memory view forwards findLive with zero store.list calls and enforces strict tenant isolation",
    async (kind) => {
      const dir = mkdtempSync(join(tmpdir(), `omega-tenant-view-findlive-${kind}-`));
      const store =
        kind === "in-memory"
          ? new InMemoryMemoryStore({ tenancy: "multi-tenant" })
          : kind === "file"
            ? new FileMemoryStore(join(dir, "mem.json"), { tenancy: "multi-tenant" })
            : await SqliteMemoryStore.open(join(dir, "mem.sqlite"), { tenancy: "multi-tenant" });
      try {
        const tenantA = { orgId: "org-a", workspaceId: "ws-a", ownerId: "user-a" } as const;
        const tenantB = { orgId: "org-b", workspaceId: "ws-b", ownerId: "user-b" } as const;
        const viewA = createTenantScopedMemoryStore(store, tenantA);
        const viewB = createTenantScopedMemoryStore(store, tenantB);

        const sessionId = "shared-tenant-sess";
        const content = "shared tenant conversation turn";

        // Tenant B already holds an identical sessionId + content record (both user/owner-bound and org-scoped).
        await viewB.put({
          scope: "user",
          orgId: tenantB.orgId,
          workspaceId: tenantB.workspaceId,
          ownerId: tenantB.ownerId,
          agentId: "agent-tenant",
          content,
          tags: ["conversation"],
          importance: 0.3,
          metadata: { sessionId },
        });
        await viewB.put({
          scope: "org",
          orgId: tenantB.orgId,
          sessionId,
          content,
          tags: ["conversation"],
          importance: 0.3,
        });

        const omegaA = createOmega({
          memory: viewA,
          providers: [fastStubProvider(0)],
          agents: [
            {
              id: "agent-tenant",
              name: "Tenant Agent",
              model: "stub:fast",
              instructions: "Test",
              memory: {
                enabled: true,
                scopes: ["user"] as const,
                writeUserMessages: true,
                writeAssistantMessages: false,
              },
            },
          ],
        });
        await omegaA.run("agent-tenant", {
          input: "warmup",
          sessionId: "sess-warm-tenant",
          userId: tenantA.ownerId,
          orgId: tenantA.orgId,
          workspaceId: tenantA.workspaceId,
        });

        const listSpy = vi.spyOn(store, "list");
        const viewAListSpy = vi.spyOn(viewA, "list");

        // (a) Automatic write for Tenant A must use findLive (0 store.list calls) and must NOT be held by Tenant B.
        await omegaA.run("agent-tenant", {
          input: content,
          sessionId,
          userId: tenantA.ownerId,
          orgId: tenantA.orgId,
          workspaceId: tenantA.workspaceId,
        });
        expect(listSpy).not.toHaveBeenCalled();
        expect(viewAListSpy).not.toHaveBeenCalled();

        // Second identical run for Tenant A IS held by Tenant A own record, still with 0 store.list calls.
        await omegaA.run("agent-tenant", {
          input: content,
          sessionId,
          userId: tenantA.ownerId,
          orgId: tenantA.orgId,
          workspaceId: tenantA.workspaceId,
        });
        expect(listSpy).not.toHaveBeenCalled();
        expect(viewAListSpy).not.toHaveBeenCalled();

        // (b) Direct findLive calls on viewA with spoofed identity/scope never return Tenant B records.
        const viewAFindLive = findLiveOf(viewA);
        const spoofedUser = await viewAFindLive({
          scope: "user",
          sessionId,
          content,
          identity: { ...tenantB },
        });
        expect(spoofedUser.every((r) => r.orgId === tenantA.orgId)).toBe(true);
        expect(spoofedUser).toHaveLength(1);

        const spoofedOrg = await viewAFindLive({
          scope: "org",
          sessionId,
          content,
          identity: { ...tenantB },
        });
        expect(spoofedOrg).toHaveLength(0);

        await expect(
          viewAFindLive({
            sessionId,
            content,
            allTenants: true,
          }),
        ).rejects.toThrow(MemoryScopeError);
        expect(listSpy).not.toHaveBeenCalled();

        // Verify exact record counts stored (Tenant A wrote exactly 1 user record; Tenant B untouched).
        listSpy.mockRestore();
        const tenantARecords = await viewA.list("user");
        expect(tenantARecords.filter((r) => r.content === content)).toHaveLength(1);
      } finally {
        if ("close" in store && typeof store.close === "function") {
          await store.close();
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("tenant-scoped memory view omits findLive when underlying store lacks it and re-filters leaky underlying findLive", async () => {
    const backing: MemoryRecord[] = [];
    const customWithoutFindLive: MemoryStore = {
      async put(record) {
        const now = new Date().toISOString();
        const saved: MemoryRecord = {
          ...record,
          id: `c_${backing.length + 1}`,
          createdAt: now,
          updatedAt: now,
        };
        backing.push(saved);
        return saved;
      },
      async search(_query: MemoryQuery): Promise<MemorySearchResult[]> {
        return [];
      },
      async list() {
        return [...backing];
      },
      async delete() {
        return false;
      },
    };
    const viewWithout = createTenantScopedMemoryStore(customWithoutFindLive, { orgId: "org-a" });
    expect((viewWithout as unknown as Record<symbol, unknown>)[FIND_LIVE_SYMBOL]).toBeUndefined();

    // Leaky underlying store whose findLive ignores identity/scope and returns another tenant record too.
    const now = new Date().toISOString();
    const foreignRecord: MemoryRecord = {
      id: "foreign_1",
      scope: "user",
      orgId: "org-b",
      ownerId: "user-b",
      sessionId: "sess-1",
      content: "leaky",
      tags: [],
      importance: 0.5,
      createdAt: now,
      updatedAt: now,
    };
    const ownRecord: MemoryRecord = {
      id: "own_1",
      scope: "user",
      orgId: "org-a",
      ownerId: "user-a",
      sessionId: "sess-1",
      content: "leaky",
      tags: [],
      importance: 0.5,
      createdAt: now,
      updatedAt: now,
    };
    let observedQuery: Record<string, unknown> | undefined;
    const leakyStore: MemoryStore = { ...customWithoutFindLive };
    Object.defineProperty(leakyStore, FIND_LIVE_SYMBOL, {
      configurable: true,
      value: async (q: Record<string, unknown>) => {
        observedQuery = q;
        return [foreignRecord, ownRecord];
      },
    });
    const viewLeaky = createTenantScopedMemoryStore(
      leakyStore,
      { orgId: "org-a", ownerId: "user-a" },
      { tenancy: "multi-tenant" },
    );
    const results = await findLiveOf(viewLeaky)({
      scope: "user",
      sessionId: "sess-1",
      content: "leaky",
      identity: { orgId: "org-b", ownerId: "user-b" },
      limit: 1,
    });
    expect(observedQuery?.identity).toEqual({ orgId: "org-a", ownerId: "user-a" });
    expect(results.map((r) => r.id)).toEqual(["own_1"]);
  });

  it("an identity read with no scope or session (the conflict gate's) reads only the identity's scope bindings and global, and keeps org-less records", async () => {
    type FindLive = (query: {
      readonly identity?: Record<string, string>;
      readonly allTenants?: boolean;
    }) => Promise<{ readonly id: string }[]>;
    const findLiveOf = (store: object): FindLive => {
      const fn = (store as Record<symbol, unknown>)[
        Symbol.for("omega.memory.findLive")
      ] as FindLive;
      return (query) => fn.call(store, query);
    };
    const ids = (rows: readonly { readonly id: string }[]) => rows.map((row) => row.id).sort();
    const dir = mkdtempSync(join(tmpdir(), "omega-bounded-identity-"));
    try {
      for (const tenancy of ["single-org", "multi-tenant"] as const) {
        // SQLite: seed rows directly so the multi-tenant store also holds org-less records (a v1 install's notes).
        const dbPath = join(dir, `${tenancy}.sqlite`);
        await (await SqliteMemoryStore.open(dbPath, { tenancy })).close();
        const seedDb = new DatabaseSync(dbPath);
        const insert = seedDb.prepare(
          "INSERT INTO omega_memory (id, kind, scope, owner_id, org_id, workspace_id, agent_id, session_id, content, tags_json, importance, created_at, updated_at, metadata_json, record_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const at = new Date().toISOString();
        const row = (
          id: string,
          scope: string,
          ownerId: string | null,
          orgId: string | null,
          workspaceId: string | null,
        ) =>
          insert.run(
            id,
            "semantic",
            scope,
            ownerId,
            orgId,
            workspaceId,
            null,
            null,
            `note ${id}`,
            "[]",
            0.5,
            at,
            at,
            null,
            null,
          );
        seedDb.exec("BEGIN");
        row("ada-acme", "user", "ada", "acme", null);
        row("ada-orgless", "user", "ada", null, null);
        row("ws-acme", "workspace", null, "acme", "w1");
        row("shared", "global", null, null, null);
        for (let i = 0; i < 400; i += 1) row(`bob-${i}`, "user", "bob", "acme", null);
        for (let i = 0; i < 400; i += 1) row(`ws2-${i}`, "workspace", null, "acme", "w2");
        seedDb.exec("COMMIT");
        seedDb.close();
        const store = await SqliteMemoryStore.open(dbPath, { tenancy });
        try {
          const identity = { ownerId: "ada", orgId: "acme", workspaceId: "w1" };
          const db = (
            store as unknown as {
              db: { prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] } };
            }
          ).db;
          const prepare = db.prepare.bind(db);
          let rowsRead = 0;
          db.prepare = (sql: string) => {
            const statement = prepare(sql);
            const all = statement.all.bind(statement);
            return Object.assign(statement, {
              all: (...a: unknown[]) => {
                const rows = all(...a);
                rowsRead += rows.length;
                return rows;
              },
            });
          };
          const found = await findLiveOf(store)({ identity });
          db.prepare = prepare;
          // The same records the list law gives the identity, org-less note included, from the 4 rows its bindings name.
          expect(ids(found)).toEqual(ids(await store.list(undefined, { identity })));
          expect(ids(found)).toContain("ada-orgless");
          expect(rowsRead).toBeLessThanOrEqual(4);
        } finally {
          await store.close();
        }
      }

      // InMemory: once its index is built, an identity read never walks the record map.
      const memory = new InMemoryMemoryStore();
      for (let i = 0; i < 400; i += 1)
        await memory.put({
          scope: "user",
          ownerId: "bob",
          content: `bob ${i}`,
          tags: [],
          importance: 0.5,
        });
      const ada = await memory.put({
        scope: "user",
        ownerId: "ada",
        content: "ada note",
        tags: [],
        importance: 0.5,
      });
      const shared = await memory.put({
        scope: "global",
        content: "shared note",
        tags: [],
        importance: 0.5,
      });
      await findLiveOf(memory)({ identity: { ownerId: "ada" } });
      const values = vi.spyOn(
        (memory as unknown as { records: Map<string, unknown> }).records,
        "values",
      );
      const found = await findLiveOf(memory)({ identity: { ownerId: "ada" } });
      expect(values).not.toHaveBeenCalled();
      values.mockRestore();
      expect(ids(found)).toEqual([ada.id, shared.id].sort());
      expect(ids(found)).toEqual(
        ids(await memory.list(undefined, { identity: { ownerId: "ada" } })),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });


});


describe("bounded store reads for gatedPut/fact-writer, conflict gate, and session digest", () => {
  async function openStoreByKind(
    kind: "in-memory" | "file" | "sqlite",
    options?: { readonly tenancy?: "single-org" | "multi-tenant" },
  ): Promise<{ store: MemoryConnector; cleanup: () => void }> {
    const tenancy = options?.tenancy;
    if (kind === "in-memory") {
      return {
        store: new InMemoryMemoryStore({
          embedder: null,
          ...(tenancy !== undefined ? { tenancy } : {}),
        }),
        cleanup: () => {},
      };
    }
    const dir = mkdtempSync(join(tmpdir(), `omega-bounded-reads-${kind}-`));
    if (kind === "file") {
      const store = new FileMemoryStore(join(dir, "memory.json"), {
        embedder: null,
        ...(tenancy !== undefined ? { tenancy } : {}),
      });
      return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
    }
    const store = await SqliteMemoryStore.open(join(dir, "memory.db"), {
      ...(tenancy !== undefined ? { tenancy } : {}),
    });
    return {
      store,
      cleanup: () => {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: gatedPut provenance and conversationFactWriter use bounded lookups with zero store.list calls",
    async (kind) => {
      const { store, cleanup } = await openStoreByKind(kind);
      try {
        // Seed unrelated sessions and owners to verify bounded lookup never scans the full store.
        for (let i = 0; i < 40; i += 1) {
          await store.put({
            scope: "user",
            ownerId: `other-user-${i}`,
            agentId: "fact-agent",
            kind: "episodic",
            content: `unrelated memory ${i}`,
            tags: ["conversation"],
            importance: 0.3,
            metadata: { sessionId: `other-session-${i}` },
          });
        }
        const factWriter: ConversationFactWriter = async (input) => {
          const latest = input.sources.at(-1)!;
          return {
            facts: [
              {
                subject: "Ada",
                relation: "lives_in",
                object: latest.content.includes("Kyoto") ? "Kyoto" : "Osaka",
                content: latest.content,
                kind: "semantic",
                assertionStatus: "completed",
                negated: false,
                event: false,
                supports: [
                  {
                    recordId: latest.recordId,
                    start: latest.start,
                    end: latest.end,
                    quote: latest.content,
                  },
                ],
              },
            ],
          };
        };
        const runtime = new OmegaRuntime({
          memory: store,
          providers: new ProviderRegistry().register(fastStubProvider()),
          trace: new InMemoryTraceSink(),
          autoTracing: false,
          sandboxFactory: () => new NoopSandbox(),
          conversationFactWriter: factWriter,
          conversationFactTimeoutMs: 2000,
          memoryMaintenance: false,
        });
        const agent: AgentSpec = {
          id: "fact-agent",
          name: "FactAgent",
          model: "stub:fast",
          instructions: "Reply briefly.",
          memory: {
            enabled: true,
            scopes: ["user"],
            writeUserMessages: true,
            writeAssistantMessages: false,
            topK: 5,
            workingMemory: false,
          },
        };

        const listSpy = vi.spyOn(store, "list");
        const r1 = await runtime.run(agent, {
          input: "Ada lives in Osaka.",
          sessionId: "sess-facts-1",
          userId: "ada",
        });
        const r2 = await runtime.run(agent, {
          input: "Ada moved to Kyoto.",
          sessionId: "sess-facts-1",
          userId: "ada",
        });
        expect(listSpy).not.toHaveBeenCalled();

        // Both raw turns have monotonically increasing turnIndex and derived facts were persisted.
        const raw1 = r1.memoriesWritten.find((r) => r.tags.includes("conversation"));
        const raw2 = r2.memoriesWritten.find((r) => r.tags.includes("conversation"));
        expect((raw1?.metadata?.source as { turnIndex?: number } | undefined)?.turnIndex).toBe(0);
        expect((raw2?.metadata?.source as { turnIndex?: number } | undefined)?.turnIndex).toBe(1);
        expect(r1.memoriesWritten.some((r) => r.kind === "semantic" && r.content.includes("Osaka"))).toBe(true);
        expect(r2.memoriesWritten.some((r) => r.kind === "semantic" && r.content.includes("Kyoto"))).toBe(true);
      } finally {
        cleanup();
      }
    },
  );

  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: conflict gate bounds tenant and link-endpoint reads with zero store.list calls",
    async (kind) => {
      const { store, cleanup } = await openStoreByKind(kind, { tenancy: "multi-tenant" });
      try {
        // Seed unrelated tenants and a hidden cross-tenant link + dangling link.
        for (let i = 0; i < 30; i += 1) {
          await store.put({
            scope: "user",
            orgId: `org-noise-${i}`,
            ownerId: `user-noise-${i}`,
            agentId: "conflict-agent",
            kind: "semantic",
            content: `I always prefer window seats noise-${i}.`,
            tags: ["preference"],
            importance: 0.5,
          });
        }
        const orgAPref = await store.put({
          scope: "user",
          orgId: "org-a",
          ownerId: "ada",
          agentId: "conflict-agent",
          kind: "semantic",
          content: "I prefer window seats.",
          tags: ["preference"],
          importance: 0.7,
        });
        const orgBPref = await store.put({
          scope: "user",
          orgId: "org-b",
          ownerId: "ada",
          agentId: "conflict-agent",
          kind: "semantic",
          content: "I prefer aisle seats.",
          tags: ["preference"],
          importance: 0.7,
        });
        // Add a contradiction link between two records in org-b (hidden from org-a) so conflict gate
        // must classify unknown link endpoints via bounded findLive({ ids, allTenants: true }).
        const orgBContradiction = await store.put({
          scope: "user",
          orgId: "org-b",
          ownerId: "ada",
          agentId: "conflict-agent",
          kind: "semantic",
          content: "I do not prefer aisle seats.",
          tags: ["preference"],
          importance: 0.7,
        });
        await store.createLink({
          sourceId: orgBPref.id,
          targetId: orgBContradiction.id,
          kind: "contradicts",
        });

        // Also seed a same-tenant contradiction link inside org-a to prove conflict blocking still fires.
        const orgAConflict = await store.put({
          scope: "user",
          orgId: "org-a",
          ownerId: "ada",
          agentId: "conflict-agent",
          kind: "semantic",
          content: "I never want window seats.",
          tags: ["preference"],
          importance: 0.7,
        });
        await store.createLink({
          sourceId: orgAPref.id,
          targetId: orgAConflict.id,
          kind: "contradicts",
        });

        const listSpy = vi.spyOn(store, "list");
        const trace = new InMemoryTraceSink();
        const strictPolicy = { mode: "strict" as const };

        // (1) org-a write is blocked by org-a's own contradiction link with 0 store.list calls.
        const blocked = await persistAutomaticConversationMemoryRecord({
          memory: store,
          trace,
          traceId: "trace-cg-1",
          runId: "run-cg-1",
          record: {
            scope: "user",
            orgId: "org-a",
            ownerId: "ada",
            agentId: "conflict-agent",
            kind: "semantic",
            content: "Seat note for org-a.",
            tags: ["conversation"],
            importance: 0.5,
          },
          conflictPolicy: strictPolicy,
        });
        expect(blocked).toBeUndefined();

        // (2) org-c write (no contradictions in org-c) is admitted despite org-a and org-b links, with 0 store.list calls.
        const allowed = await persistAutomaticConversationMemoryRecord({
          memory: store,
          trace,
          traceId: "trace-cg-2",
          runId: "run-cg-2",
          record: {
            scope: "user",
            orgId: "org-c",
            ownerId: "ada",
            agentId: "conflict-agent",
            kind: "semantic",
            content: "Seat note for org-c.",
            tags: ["conversation"],
            importance: 0.5,
          },
          conflictPolicy: strictPolicy,
        });
        expect(allowed?.content).toBe("Seat note for org-c.");

        // (3) Global-only review when candidate has no orgId uses bounded global lookup (0 store.list calls)
        // before multi-tenant store.put rejects an un-orged write.
        await expect(
          persistAutomaticConversationMemoryRecord({
            memory: store,
            trace,
            traceId: "trace-cg-3",
            runId: "run-cg-3",
            record: {
              scope: "global",
              kind: "semantic",
              content: "Shared release note.",
              tags: ["global"],
              importance: 0.5,
            },
            conflictPolicy: strictPolicy,
          }),
        ).rejects.toThrow(MemoryScopeError);
        expect(listSpy).not.toHaveBeenCalled();
      } finally {
        cleanup();
      }
    },
  );

  it.each(["in-memory", "file", "sqlite"] as const)(
    "%s: session digest assembly and reflector use bounded findLive with zero store.list calls",
    async (kind) => {
      const { store, cleanup } = await openStoreByKind(kind);
      try {
        // Seed unrelated non-digest records across many sessions/owners.
        for (let i = 0; i < 40; i += 1) {
          await store.put({
            scope: "workspace",
            workspaceId: `w-other-${i}`,
            ownerId: `other-${i}`,
            agentId: "digest-agent",
            kind: "episodic",
            content: `unrelated history turn ${i}`,
            tags: ["conversation"],
            importance: 0.3,
          });
        }
        const liveTurn = await store.put({
          scope: "workspace",
          workspaceId: "w1",
          ownerId: "ada",
          agentId: "digest-agent",
          kind: "episodic",
          content: "We finalized the garden greenhouse blueprint on Tuesday.",
          tags: ["conversation"],
          importance: 0.3,
        });
        const deletedTurn = await store.put({
          scope: "workspace",
          workspaceId: "w1",
          ownerId: "ada",
          agentId: "digest-agent",
          kind: "episodic",
          content: "The temporary placeholder budget number should be removed.",
          tags: ["conversation"],
          importance: 0.3,
        });
        await store.put({
          scope: "workspace",
          workspaceId: "w1",
          ownerId: "ada",
          agentId: "digest-agent",
          kind: "episodic",
          content: liveTurn.content,
          tags: ["session-digest"],
          importance: 0.5,
          metadata: {
            sessionDigest: {
              version: "session-digest/v1",
              sessionId: "s-digest-1",
              startedAt: "2026-01-03T09:00:00.000Z",
              turnCount: 1,
              sentences: [{ text: liveTurn.content, sourceId: liveTurn.id }],
            },
            source: { timestamp: "2026-01-03T09:00:00.000Z" },
          },
        });
        await store.put({
          scope: "workspace",
          workspaceId: "w1",
          ownerId: "ada",
          agentId: "digest-agent",
          kind: "episodic",
          content: deletedTurn.content,
          tags: ["session-digest"],
          importance: 0.5,
          metadata: {
            sessionDigest: {
              version: "session-digest/v1",
              sessionId: "s-digest-2",
              startedAt: "2026-01-04T09:00:00.000Z",
              turnCount: 1,
              sentences: [{ text: deletedTurn.content, sourceId: deletedTurn.id }],
            },
            source: { timestamp: "2026-01-04T09:00:00.000Z" },
          },
        });
        // Delete one cited source turn to prove reflector's bounded findLive({ ids }) detects erasure.
        await store.delete(deletedTurn.id);

        const agent: AgentSpec = {
          id: "digest-agent",
          name: "DigestAgent",
          model: "stub:fast",
          instructions: "Answer.",
          memory: {
            enabled: true,
            scopes: ["workspace"],
            retrieval: { mode: "keyword" },
            contextBudget: 800,
            writeUserMessages: false,
            writeAssistantMessages: false,
          },
        };
        const context: RuntimeContext = {
          runId: "run-digest",
          traceId: "trace-digest",
          agent,
          sessionId: "current-session",
          workspaceId: "w1",
        };

        const listSpy = vi.spyOn(store, "list");

        // (1) Standard summary digest assembly uses findLive({ hasSessionDigest: true, identity }).
        const summaryPack = await assembleContextPack({
          agent,
          context,
          input: {
            input: "Summarize what we discussed earlier across sessions.",
            sessionId: "current-session",
            workspaceId: "w1",
            userId: "ada",
          },
          memory: store,
          options: { sessionDigestShare: 0.35 },
        });
        const summaryText = renderContextPack(summaryPack);
        expect(summaryText).toContain("Session 1 -");
        expect(summaryText).toContain("greenhouse blueprint");

        // (2) Reflector verifies live source IDs via findLive({ ids, identity }) and drops deleted source sentence.
        const reflectedPack = await assembleContextPack({
          agent,
          context,
          input: {
            input: "What did we finalize?",
            sessionId: "current-session",
            workspaceId: "w1",
            userId: "ada",
          },
          memory: store,
          options: {
            sessionDigestShare: 0.35,
            sessionDigestMode: "always",
            sessionDigestReflector: true,
          },
        });
        const reflectedText = renderContextPack(reflectedPack);
        expect(reflectedText).toContain("Session 1 -");
        expect(reflectedText).toContain("greenhouse blueprint");
        const digestSection = reflectedPack.blocks?.find((b) => b.content.includes("Session 1 -"))?.content ?? reflectedText;
        expect(digestSection).toContain("greenhouse blueprint");
        expect(digestSection).not.toContain("temporary placeholder budget number");

        // (3) factResolveAuto also uses bounded findLive({ identity }) rather than store.list.
        const autoPack = await assembleContextPack({
          agent,
          context,
          input: {
            input: "What did we finalize?",
            sessionId: "current-session",
            workspaceId: "w1",
            userId: "ada",
          },
          memory: store,
          options: {
            sessionDigestShare: 0.35,
            sessionDigestMode: "always",
            sessionDigestReflector: true,
            factResolveAuto: true,
          },
        });
        expect(renderContextPack(autoPack)).toContain("greenhouse blueprint");

        // (4) Tenant-scoped view also uses bounded findLive with 0 list calls on view or backing store.
        const view = createTenantScopedMemoryStore(store, {
          workspaceId: "w1",
          ownerId: "ada",
        });
        const viewListSpy = vi.spyOn(view, "list");
        const viewPack = await assembleContextPack({
          agent,
          context,
          input: {
            input: "What did we finalize?",
            sessionId: "current-session",
            workspaceId: "w1",
            userId: "ada",
          },
          memory: view,
          options: {
            sessionDigestShare: 0.35,
            sessionDigestMode: "always",
            sessionDigestReflector: true,
          },
        });
        const viewText = renderContextPack(viewPack);
        expect(viewText).toContain("Session 1 -");
        expect(viewText).toContain("greenhouse blueprint");
        const viewDigestSection = viewPack.blocks?.find((b) => b.content.includes("Session 1 -"))?.content ?? viewText;
        expect(viewDigestSection).toContain("greenhouse blueprint");
        expect(viewDigestSection).not.toContain("temporary placeholder budget number");

        expect(viewListSpy).not.toHaveBeenCalled();
        expect(listSpy).not.toHaveBeenCalled();
      } finally {
        cleanup();
      }
    },
  );

  it("validates ids and hasSessionDigest on findLive and keeps digest/binding indexes consistent across mutations", async () => {
    const store = new InMemoryMemoryStore({ embedder: null });
    const findLive = findLiveOf(store);
    await expect(
      findLive({ hasSessionDigest: "yes" as unknown as boolean }),
    ).rejects.toThrow(TypeError);
    await expect(
      findLive({ ids: "not-an-array" as unknown as string[] }),
    ).rejects.toThrow(TypeError);
    await expect(
      findLive({ ids: [new String("mem_1") as unknown as string] }),
    ).rejects.toThrow(TypeError);

    const rec = await store.put({
      scope: "user",
      ownerId: "ada",
      kind: "episodic",
      content: "digest v1",
      tags: ["session-digest"],
      importance: 0.5,
      metadata: {
        sessionDigest: {
          version: "session-digest/v1",
          sessionId: "s1",
          startedAt: "2026-01-01T00:00:00.000Z",
          turnCount: 1,
          sentences: [],
        },
      },
    });
    expect((await findLive({ hasSessionDigest: true, identity: { ownerId: "ada" } })).map((r) => r.id)).toEqual([rec.id]);
    expect((await findLive({ ids: [rec.id, rec.id], identity: { ownerId: "ada" } })).map((r) => r.id)).toEqual([rec.id]);

    // Removing sessionDigest metadata via update drops it from the digest index while keeping binding index intact.
    await store.update(rec.id, { content: "plain v2", metadata: {} });
    expect(await findLive({ hasSessionDigest: true, identity: { ownerId: "ada" } })).toEqual([]);
    expect((await findLive({ scope: "user", identity: { ownerId: "ada" } })).map((r) => r.id)).toEqual([rec.id]);

    // Deleting removes it from both binding and id lookups.
    await store.delete(rec.id);
    expect(await findLive({ scope: "user", identity: { ownerId: "ada" } })).toEqual([]);
    expect(await findLive({ ids: [rec.id], identity: { ownerId: "ada" } })).toEqual([]);
  });
});
