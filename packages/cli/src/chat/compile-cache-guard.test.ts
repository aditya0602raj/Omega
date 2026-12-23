import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EchoModelProvider, LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeCompileCache, trackPrograms, type StartCache } from "../compile-cache-folder.js";
import { runWorkspaceLifecycleHooks } from "./lifecycle-hooks.js";
import { createChatToolRuntime } from "./tool-runtime.js";
import { executeBoundedVerifyCommand } from "./verify-tree.js";
import { setupCreatedWorktree } from "./worktree-setup.js";

const KEY = Symbol.for("omega.start-cache");
const own = globalThis as { [KEY]?: StartCache };

let root: string;
let home: string;
let cache: string;
let exits: (() => void)[];
beforeEach(() => {
  // Each case gets a guard without earlier chats, and the question without the rest of the program behind it.
  vi.resetModules();
  vi.doMock("./omega-folder.js", () => ({ sandboxCanWrite: () => true }));
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-compile-cache-guard-")));
  home = path.join(root, "person", ".omega");
  cache = path.join(home, "compile-cache");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env = { OMEGA_HOME: home };
  makeCompileCache(env);
  own[KEY] = trackPrograms(env, home);
  exits = [];
  const once = process.once.bind(process);
  vi.spyOn(process, "once").mockImplementation(((name: string, run: () => void) => {
    if (name === "exit") exits.push(run);
    else once(name as "exit", run);
    return process;
  }) as typeof process.once);
});
afterEach(() => {
  delete own[KEY];
  vi.restoreAllMocks();
  vi.doUnmock("./omega-folder.js");
  rmSync(root, { recursive: true, force: true });
});
const guard = async (answer: (home: string) => boolean) =>
  (await import("./compile-cache-guard.js")).guardCompileCache(answer);
/** What Omega's home holds. */
const there = () => readdirSync(home);

describe.skipIf(process.platform === "win32")(
  "the compile cache and the commands of a chat",
  () => {
    it("stays when no command could write it, and is made when the chat ends", async () => {
      const check = await guard(() => false);
      check()();
      expect(existsSync(cache)).toBe(true);
      rmSync(cache, { recursive: true });
      for (const exit of exits) exit();
      expect(existsSync(cache)).toBe(true);
    });

    it("is deleted after each command that could write it and when the chat ends, after one question", async () => {
      const answer = vi.fn(() => true);
      const check = await guard(answer);
      expect([existsSync(cache), answer.mock.calls]).toEqual([true, []]);
      check()();
      expect([existsSync(cache), answer.mock.calls]).toEqual([false, [[home]]]);
      mkdirSync(cache);
      check()();
      expect(existsSync(cache)).toBe(false);
      mkdirSync(cache);
      for (const exit of exits) exit();
      expect([existsSync(cache), answer.mock.calls.length]).toEqual([false, 1]);
    });

    it("is deleted at the end when one of two chats could write it, also without a command in this process", async () => {
      await guard(() => false);
      await guard(() => true);
      expect(exits).toHaveLength(1);
      for (const exit of exits) exit();
      expect(existsSync(cache)).toBe(false);
    });

    it("a mark lies beside the cache while a command runs that could write it, or that nobody has asked about yet", async () => {
      const mark = `compile-cache.${process.pid}`;
      const check = await guard(() => true);
      const [first, second] = [check(), check()];
      expect(there()).toEqual(["compile-cache", mark]);
      first();
      expect(there()).toEqual([mark]);
      second();
      expect(there()).toEqual([]);

      makeCompileCache({ OMEGA_HOME: home });
      const other = await guard(() => false);
      const ended = other();
      expect(there()).toEqual(["compile-cache", mark]);
      ended();
      expect(there()).toEqual(["compile-cache"]);
      other();
      expect(there()).toEqual(["compile-cache"]);

      check();
      for (const exit of exits) exit();
      expect(there()).toEqual([mark]); // the command goes on
    });

    it("counts no answer as yes", async () => {
      const check = await guard(() => {
        throw new Error("cannot tell");
      });
      check()();
      expect(existsSync(cache)).toBe(false);
    });

    it("asks nothing without the launcher", async () => {
      delete own[KEY];
      const answer = vi.fn(() => true);
      (await guard(answer))()();
      expect(answer).not.toHaveBeenCalled();
      expect(exits).toEqual([]);
    });

    it("a chat's own commands: a failed one counts too", async () => {
      const chat = await createChatToolRuntime({
        provider: new EchoModelProvider(),
        config: {},
        workspaceRoot: path.join(root, "person"),
        io: {},
        json: true,
        isTty: false,
        buildBaseTools: () => [],
        loadMcpTools: async () => ({ tools: [], notes: [], diagnostics: [] }),
        sandboxPolicyOptions: { confineShell: "off" },
        discoverPlatformTools: async () => ({ tools: [], notes: [] }),
      });
      try {
        await chat.mentionSandbox.run({ command: "true", args: [] });
        expect(existsSync(cache)).toBe(false);
        mkdirSync(cache);
        await expect(
          chat.mentionSandbox.run({ command: "cat", args: [".ssh/id_rsa"] }),
        ).rejects.toThrow();
        expect(existsSync(cache)).toBe(false);
      } finally {
        await chat.dispose();
      }
    });

    it("a second sandbox counts from its first command on", async () => {
      const { guardCompileCacheFrom } = await import("./compile-cache-guard.js");
      const sandbox = guardCompileCacheFrom(
        new LocalSandbox({ mode: "local", root, confineShell: "off" }),
      );
      expect([existsSync(cache), exits]).toEqual([true, []]);
      await sandbox.run({ command: "true", args: [] });
      expect(existsSync(cache)).toBe(false);
      mkdirSync(cache);
      for (const exit of exits) exit();
      expect(existsSync(cache)).toBe(false);
    });

    it.each([
      ["the folder above Omega's home", () => path.join(root, "person"), true],
      ["Omega's home", () => home, true],
      ["the cache", () => cache, true],
      ["another folder of Omega's home", () => path.join(home, "skills"), false],
      ["a folder that is gone", () => path.join(root, "gone"), true],
      ["another project", () => path.join(root, "project"), false],
    ])("%s given to the chat's file tools", async (_name, folder, counts) => {
      for (const made of [path.join(home, "skills"), path.join(root, "project")]) mkdirSync(made);
      await guard(() => false);
      const { guardCompileCacheFolders } = await import("./compile-cache-guard.js");
      const mark = `compile-cache.${process.pid}`;
      expect(guardCompileCacheFolders([folder()])).toEqual([folder()]);
      expect(guardCompileCacheFolders([])).toEqual([]); // taken back
      expect(there().includes(mark)).toBe(counts);
      for (const exit of exits) exit();
      expect(there()).toEqual(counts ? ["skills"] : ["compile-cache", "skills"]);
    });

    it("a team member's own sandboxes count", async () => {
      const { chatSocietyMemberCopyTools } = await import("./society-member-copies.js");
      const copy = await chatSocietyMemberCopyTools({ workspaceRoot: root, tools: [] }).sandboxFor(
        root,
      );
      await copy.run({ command: "true", args: [] }).catch(() => {});
      expect(existsSync(cache)).toBe(false);
      makeCompileCache({ OMEGA_HOME: home });
      const { societyShareToolsSandbox } = await import("../society/share-tools-sandbox.js");
      const shared = societyShareToolsSandbox({ root: path.join(root, "shared"), warn: () => {} });
      await shared.run({ command: "node", args: ["none.mjs"] }).catch(() => {});
      expect(existsSync(cache)).toBe(false);
    });

    it("a project's own programs that run without a sandbox count: a hook, a check, a worktree's setup", async () => {
      const project = path.join(root, "project");
      mkdirSync(path.join(project, ".omega"), { recursive: true });
      const config = (name: string, value: unknown) =>
        writeFileSync(path.join(project, ".omega", name), JSON.stringify(value));
      config("hooks.json", { hooks: { SessionStart: [{ command: ["true"] }] } });
      config("worktree.json", { setup: ["true"] });

      const hook = { workspaceRoot: project, trusted: true, reason: "startup" } as const;
      expect(
        (await runWorkspaceLifecycleHooks({ ...hook, event: "UserPromptSubmit" })).outcomes,
      ).toEqual([]);
      expect(existsSync(cache)).toBe(true);
      expect(
        (await runWorkspaceLifecycleHooks({ ...hook, event: "SessionStart" })).outcomes,
      ).toHaveLength(1);
      expect(existsSync(cache)).toBe(false);

      mkdirSync(cache);
      expect((await executeBoundedVerifyCommand("true", project)).passed).toBe(true);
      expect(existsSync(cache)).toBe(false);

      mkdirSync(cache);
      const worktree = path.join(root, "worktree");
      mkdirSync(worktree);
      const setup = await setupCreatedWorktree({
        sourceRoot: project,
        worktreeRoot: worktree,
        branch: "b",
        created: true,
        trusted: true,
        env: process.env,
      });
      expect([setup.setupRan, existsSync(cache)]).toEqual([true, false]);
    });
  },
);
