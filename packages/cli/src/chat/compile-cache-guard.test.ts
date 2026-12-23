import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EchoModelProvider, LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteCompileCache, makeCompileCache, type StartCache } from "../compile-cache-folder.js";
import { createChatToolRuntime } from "./tool-runtime.js";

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
  own[KEY] = { home, make: () => makeCompileCache(env), remove: () => deleteCompileCache(env) };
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

describe.skipIf(process.platform === "win32")(
  "the compile cache and the commands of a chat",
  () => {
    it("stays when no command could write it, and is made when the chat ends", async () => {
      const check = await guard(() => false);
      check();
      expect(existsSync(cache)).toBe(true);
      rmSync(cache, { recursive: true });
      for (const exit of exits) exit();
      expect(existsSync(cache)).toBe(true);
    });

    it("is deleted after each command that could write it and when the chat ends, after one question", async () => {
      const answer = vi.fn(() => true);
      const check = await guard(answer);
      expect([existsSync(cache), answer.mock.calls]).toEqual([true, []]);
      check();
      expect([existsSync(cache), answer.mock.calls]).toEqual([false, [[home]]]);
      mkdirSync(cache);
      check();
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

    it("counts no answer as yes", async () => {
      const check = await guard(() => {
        throw new Error("cannot tell");
      });
      check();
      expect(existsSync(cache)).toBe(false);
    });

    it("asks nothing without the launcher", async () => {
      delete own[KEY];
      const answer = vi.fn(() => true);
      (await guard(answer))();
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
  },
);
