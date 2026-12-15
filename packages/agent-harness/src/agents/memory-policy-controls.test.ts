import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { functionModel, scriptedModel } from "@omega/core/testing";
import { createOmegaAgent } from "./create.js";
import { createOmegaAgentMemoryGate, MemoryScopeStore, resolveMemoryOptions } from "./memory.js";
import { purgeOmegaAgentMemory } from "./purge.js";
import { runOmegaAgentsCli } from "./cli.js";
import { sessionPaths } from "./session-store.js";
import { readOmegaAgentSession } from "./session-read.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "omega-mem-policy-"));
  dirs.push(root);
  await writeFile(path.join(root, "readme.txt"), "Project uses pnpm.\n", "utf8");
  return root;
}

describe("Omega Agents memory policy controls", () => {
  it("auto-approves private memory_remember on a clean run when memory.auto and rememberApproval=auto-unless-untrusted, printing undo and recording approval trail", async () => {
    const root = await makeWorkspace();
    const approvalCalls: string[] = [];
    const provider = scriptedModel({
      turns: [
        {
          toolCalls: [
            {
              id: "m1",
              name: "memory_remember",
              arguments: { content: "User prefers dark theme.", tags: ["pref"] },
            },
          ],
        },
        "Saved your preference.",
      ],
    });
    const handle = await createOmegaAgent({
      provider,
      workspaceRoot: root,
      memory: { scope: "user-prefs", auto: true, rememberApproval: "auto-unless-untrusted" },
      approval: async (req) => {
        approvalCalls.push(req.toolName);
        return true;
      },
    });
    try {
      const events: unknown[] = [];
      const res = await handle.run("Remember that I prefer dark theme.");
      expect(res.status).toBe("completed");
      expect(approvalCalls).toEqual([]);
      expect(JSON.stringify(res.traceEvents)).toContain(
        "Auto-approved private memory_remember write on clean run",
      );
      const snap = await readOmegaAgentSession(root, res.sessionId);
      const msgOut = JSON.stringify(snap);
      expect(msgOut).toMatch(/Saved 1 memory \([^)]+\) - undo: \/forget /);
      void events;
    } finally {
      await handle.close();
    }
  });

  it("prompts under Ask permissionMode even when memory.auto and rememberApproval=auto-unless-untrusted", async () => {
    const root = await makeWorkspace();
    const approvalCalls: string[] = [];
    const provider = scriptedModel({
      turns: [
        {
          toolCalls: [
            {
              id: "m1",
              name: "memory_remember",
              arguments: { content: "User prefers compact output." },
            },
          ],
        },
        "Done.",
      ],
    });
    const handle = await createOmegaAgent({
      provider,
      workspaceRoot: root,
      permissionMode: "ask",
      memory: { scope: "user-prefs", auto: true, rememberApproval: "auto-unless-untrusted" },
      approval: async (req) => {
        approvalCalls.push(req.toolName);
        return false;
      },
    });
    try {
      await handle.run("Remember compact output.");
      expect(approvalCalls).toEqual(["memory_remember"]);
    } finally {
      await handle.close();
    }
  });

  it("never auto-approves writes to shared workspace/org scopes", async () => {
    const root = await makeWorkspace();
    const approvalCalls: string[] = [];
    const provider = scriptedModel({
      turns: [
        {
          toolCalls: [
            { id: "m1", name: "memory_remember", arguments: { content: "Shared org note." } },
          ],
        },
        "Done.",
      ],
    });
    const handle = await createOmegaAgent({
      provider,
      workspaceRoot: root,
      memory: { scope: "org-shared", auto: true, rememberApproval: "auto-unless-untrusted" },
      approval: async (req) => {
        approvalCalls.push(req.toolName);
        return false;
      },
    });
    try {
      await handle.run("Remember org note.");
      expect(approvalCalls).toEqual(["memory_remember"]);
    } finally {
      await handle.close();
    }
  });

  it("forces approval on a later memory_remember after workspace-file exposure unless trustPolicy=fallible-evidence-v1", async () => {
    const root = await makeWorkspace();
    const legacyCalls: string[] = [];
    const provider1 = scriptedModel({
      turns: [
        { toolCalls: [{ id: "r1", name: "file_read", arguments: { path: "readme.txt" } }] },
        {
          toolCalls: [
            { id: "m1", name: "memory_remember", arguments: { content: "Project uses pnpm." } },
          ],
        },
        "Done.",
      ],
    });
    const legacyHandle = await createOmegaAgent({
      provider: provider1,
      workspaceRoot: root,
      memory: { scope: "user-notes", auto: true, rememberApproval: "auto-unless-untrusted" },
      approval: async (req) => {
        legacyCalls.push(req.toolName);
        return true;
      },
    });
    try {
      await legacyHandle.run("Read readme.txt and remember what package manager it uses.");
      expect(legacyCalls).toEqual(["memory_remember"]);
    } finally {
      await legacyHandle.close();
    }

    const fallibleCalls: string[] = [];
    const provider2 = scriptedModel({
      turns: [
        { toolCalls: [{ id: "r2", name: "file_read", arguments: { path: "readme.txt" } }] },
        {
          toolCalls: [
            { id: "m2", name: "memory_remember", arguments: { content: "Project uses pnpm." } },
          ],
        },
        "Done.",
      ],
    });
    const fallibleHandle = await createOmegaAgent({
      provider: provider2,
      workspaceRoot: root,
      memory: {
        scope: "user-notes-2",
        auto: true,
        rememberApproval: "auto-unless-untrusted",
        trustPolicy: "fallible-evidence-v1",
      } as never,
      approval: async (req) => {
        fallibleCalls.push(req.toolName);
        return true;
      },
    });
    try {
      await fallibleHandle.run("Read readme.txt and remember.");
      expect(fallibleCalls).toEqual([]);
    } finally {
      await fallibleHandle.close();
    }
  });

  it("ranks user-stated notes above agent-inferred notes on recall", async () => {
    const root = await makeWorkspace();
    const gate = createOmegaAgentMemoryGate([
      { scope: "ranking", sessionId: "s1", rights: ["read", "write"] },
    ]);
    const resolved = resolveMemoryOptions({ scope: "ranking", gate, auto: true })!;
    const store = await MemoryScopeStore.open(root, resolved, "s1");
    await store.rememberNote(
      "deploy target alpha staging cluster",
      ["deploy"],
      "s1",
      undefined,
      () => false,
      true,
    );
    await store.rememberNote(
      "deploy target alpha production cluster",
      ["deploy"],
      "s1",
      undefined,
      () => false,
      false,
    );
    const hits = await store.recall("deploy target alpha", 5, 500, true);
    expect(hits.length).toBe(2);
    expect(hits[0]!.content).toContain("production cluster");
  });

  it("auto-enables semantic recall when host supplies an embedder, while OMEGA_OFFLINE wins", () => {
    const embedder = { id: "host-embed-v1", embed: async () => [1, 0, 0] };
    const online = resolveMemoryOptions(
      { scope: "sem", auto: true },
      { hostEmbedder: embedder, env: {} },
    );
    expect(online?.retrieval?.embedder.id).toBe("host-embed-v1");

    const offline = resolveMemoryOptions(
      { scope: "sem", auto: true },
      { hostEmbedder: embedder, env: { OMEGA_OFFLINE: "1" } },
    );
    expect(offline?.retrieval).toBeUndefined();
  });

  it("purge --memory tombstones recalled copies in session records, lists busy sessions and exits non-zero on partial purge, and honors --keep-session-copies with disclosure", async () => {
    const root = await makeWorkspace();
    const gate = createOmegaAgentMemoryGate([
      { scope: "secret-scope", sessionId: "s1", rights: ["read", "write"] },
    ]);
    const resolved = resolveMemoryOptions({ scope: "secret-scope", gate, auto: true })!;
    const store = await MemoryScopeStore.open(root, resolved, "s1");
    await store.rememberNote(
      "Vault phrase cobalt-otter-991",
      ["vault"],
      "s1",
      undefined,
      () => false,
      false,
    );

    // Create a session whose persisted state contains a recalled copy of the note
    const handle = await createOmegaAgent({ model: "echo", workspaceRoot: root });
    await handle.run({
      task: "Notes from earlier runs: Vault phrase cobalt-otter-991",
      sessionId: "s-idle",
    });
    await handle.close();

    const idleStatePath = path.join(sessionPaths(root, "s-idle").dir, "state.json");
    expect(await readFile(idleStatePath, "utf8")).toContain("Vault phrase cobalt-otter-991");

    // 1. Default purge tombstones the recalled copy
    const res = await purgeOmegaAgentMemory(root, "secret-scope");
    expect(res.removed).toBe(true);
    expect(res.tombstonedCopies).toBeGreaterThanOrEqual(1);
    expect(res.scrubbedSessions).toContain("s-idle");
    const after = await readFile(idleStatePath, "utf8");
    expect(after).not.toContain("Vault phrase cobalt-otter-991");
    expect(after).toContain("[PURGED MEMORY RECORD]");

    // 2. Partial purge when a session is busy -> reports busySessions, partial: true, CLI exits non-zero
    const store2 = await MemoryScopeStore.open(root, resolved, "s1");
    await store2.rememberNote(
      "Secret token amber-hawk-772",
      ["vault"],
      "s1",
      undefined,
      () => false,
      false,
    );
    const busyHandle = await createOmegaAgent({
      provider: functionModel({ respond: () => new Promise(() => undefined) }),
      workspaceRoot: root,
      maxDurationMs: 30_000,
    });
    const pending = busyHandle.run({ task: "Secret token amber-hawk-772", sessionId: "s-busy" });
    for (let i = 0; i < 100 && !existsSync(sessionPaths(root, "s-busy").claim); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let cliCode = 0;
    try {
      cliCode = await runOmegaAgentsCli([
        "purge",
        "--workspace",
        root,
        "--memory",
        "secret-scope",
        "--json",
      ]);
    } finally {
      stdoutSpy.mockRestore();
      await busyHandle.close();
      await pending;
    }
    expect(cliCode).toBe(1);

    // 3. --keep-session-copies opts out and emits explicit disclosure
    const store3 = await MemoryScopeStore.open(root, resolved, "s1");
    await store3.rememberNote(
      "Keepable note quartz-fox-331",
      ["vault"],
      "s1",
      undefined,
      () => false,
      false,
    );
    const kept = await purgeOmegaAgentMemory(root, "secret-scope", { keepSessionCopies: true });
    expect(kept.removed).toBe(true);
    expect(kept.keptSessionCopies).toBe(true);
    expect(kept.disclosure).toMatch(/--keep-session-copies/);
  });

  it("purge --memory scrubs only conversation text, so a one-word note never rewrites roles, ids or config", async () => {
    const root = await makeWorkspace();
    const gate = createOmegaAgentMemoryGate([
      { scope: "short-scope", sessionId: "s1", rights: ["read", "write"] },
    ]);
    const resolved = resolveMemoryOptions({ scope: "short-scope", gate, auto: true })!;
    const store = await MemoryScopeStore.open(root, resolved, "s1");
    await store.rememberNote("user", ["short"], "s1", undefined, () => false, false);

    const handle = await createOmegaAgent({ model: "echo", workspaceRoot: root });
    await handle.run({ task: "the user likes tabs", sessionId: "s-short" });
    await handle.close();
    const statePath = path.join(sessionPaths(root, "s-short").dir, "state.json");
    const before = JSON.parse(await readFile(statePath, "utf8")) as {
      history: { role: string }[];
      config: unknown;
      sessionId: string;
    };

    const res = await purgeOmegaAgentMemory(root, "short-scope");
    expect(res.removed).toBe(true);
    expect(res.scrubbedSessions).toContain("s-short");
    const after = JSON.parse(await readFile(statePath, "utf8")) as {
      history: { role: string; content: unknown }[];
      config: unknown;
      sessionId: string;
    };
    expect(after.history.map((m) => m.role)).toEqual(before.history.map((m) => m.role));
    expect(after.config).toEqual(before.config);
    expect(after.sessionId).toBe(before.sessionId);
    expect(JSON.stringify(after.history[0]!.content)).toContain("[PURGED MEMORY RECORD]");
    expect(JSON.stringify(after.history[0]!.content)).not.toContain("user");

    const snap = await readOmegaAgentSession(root, "s-short");
    expect(snap?.sessionId).toBe("s-short");
    const resumed = await createOmegaAgent({ model: "echo", workspaceRoot: root });
    try {
      const again = await resumed.run({ task: "continue", sessionId: "s-short" });
      expect(again.status).toBe("completed");
    } finally {
      await resumed.close();
    }
  });
});
