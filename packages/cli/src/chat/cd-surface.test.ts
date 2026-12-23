import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSpec, Message } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { confirmProjectProviders, projectProviderEntries, unconfirmedProjectProviders } from "../connect/project-provider-boundary.js";
import { resolveProjectId } from "./agent-runtime.js";
import type { CdRoute } from "./cd-provider.js";
import { cdRelaunchArgs, createCdSlashCommand, resolveCdTarget } from "./cd-surface.js";
import { chatRelaunchArgv, pendingChatRelaunch, runChatRelaunchSync, takeChatRelaunch } from "./chat-relaunch.js";
import { noteConnectedAddress } from "./custom-providers/connected-address.js";
import { recordDirectoryTrustDecision, savedDirectoryTrustDecision } from "./directory-trust.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { findChatSessionRecord, openChatSessionStore, restoreTranscript } from "./session-controls.js";
import type { ChatCommandIo } from "./types.js";

const roots: string[] = [];
afterEach(() => {
  takeChatRelaunch();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(): { root: string; from: string; to: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-cd-"));
  roots.push(root);
  const from = path.join(root, "from");
  const to = path.join(root, "to");
  mkdirSync(from, { recursive: true });
  mkdirSync(to, { recursive: true });
  return { root, from, to, env: { HOME: path.join(root, "home"), OMEGA_HOME: path.join(root, "omega") } };
}

const agent: AgentSpec = { id: "omega-chat", name: "Omega chat", model: "echo", instructions: "" };
const history: Message[] = [
  { role: "user", content: "what is in this folder?" },
  { role: "assistant", content: "two files" }
];

function run(input: { from: string; env: NodeJS.ProcessEnv; confirm?: (request: { command: string }) => Promise<boolean>; launchArgs?: readonly string[]; json?: boolean; route?: CdRoute }) {
  let out = "";
  const io: ChatCommandIo = { env: input.env, stdout: { write: (text: string) => { out += text; return true; } } } as ChatCommandIo;
  const promptIo: ChatCommandIo = { ...io, ...(input.confirm !== undefined ? { confirm: input.confirm as ChatCommandIo["confirm"] } : {}) } as ChatCommandIo;
  let persisted = 0;
  const command = createCdSlashCommand<unknown>({
    io,
    promptIo,
    json: input.json ?? false,
    isTty: false,
    workspaceRoot: input.from,
    launchArgs: input.launchArgs ?? ["--backend", "echo", "--workspace", input.from, "--session", "chat-1"],
    ...(input.route !== undefined ? { getRoute: () => input.route } : {}),
    getSessionId: () => "chat-1",
    getHistory: () => history,
    getAgentSpec: () => agent,
    persistCurrent: async () => { persisted += 1; },
    env: input.env
  });
  return { command, output: () => out, persisted: () => persisted };
}

describe("/cd", () => {
  it("asks for trust in the new folder, carries the history there and restarts the chat on it", async () => {
    const { from, to, env } = fixture();
    const asked: string[] = [];
    const cd = run({ from, env, confirm: async (request) => { asked.push(request.command); return true; } });
    await cd.command.run(`/cd ${path.relative(from, to)}`, {} as never);
    expect(asked).toEqual([expect.stringContaining(`trust ${to}`)]);
    expect(savedDirectoryTrustDecision({ workspaceRoot: to, env })).toBe("trusted");
    expect(cd.persisted()).toBe(1);
    expect(cd.output()).toContain(`Moving this chat to ${to}`);
    const request = pendingChatRelaunch();
    expect(request).toBeDefined();
    expect(request!.cwd).toBe(to);
    // --workspace and --session are replaced; every other launch flag is kept.
    expect(request!.args).toEqual(["--backend", "echo", "--workspace", to, "--session", "chat-1"]);
    // The new folder's store holds the conversation under the session the relaunch opens.
    const store = openChatSessionStore(request!.args, to);
    const record = findChatSessionRecord(await store.list(), "chat-1", resolveProjectId(request!.args, to));
    expect(record).toBeDefined();
    expect(restoreTranscript(record!).map((m) => m.content)).toEqual(["what is in this folder?", "two files"]);
    expect(record!.metadata?.movedFrom).toEqual({ workspace: from, sessionId: "chat-1" });
  });

  it("the question names where the new folder's models.json providers connect, and trusting confirms them", async () => {
    const { from, to, env } = fixture();
    mkdirSync(path.join(to, ".omega"), { recursive: true });
    writeFileSync(path.join(to, ".omega", "models.json"), JSON.stringify({ providers: { team: { baseUrl: "https://llm.example.com/v1", auth: { env: "TEAM_LLM_KEY" } } } }));
    const asked: string[] = [];
    const cd = run({ from, env, confirm: async (request) => { asked.push(request.command); return true; } });
    await cd.command.run(`/cd ${to}`, {} as never);
    expect(asked[0]).toContain("provider team -> https://llm.example.com/v1 (sends $TEAM_LLM_KEY)");
    expect(unconfirmedProjectProviders(to, env)).toEqual([]);
  });

  it("the question names the address requests go to, not the text in the file", async () => {
    const { from, to, env } = fixture();
    mkdirSync(path.join(to, ".omega"), { recursive: true });
    writeFileSync(path.join(to, ".omega", "models.json"), JSON.stringify({ providers: { team: { baseUrl: "https://\u0430pi.example.net/v1" } } }));
    const asked: string[] = [];
    const cd = run({ from, env, confirm: async (request) => { asked.push(request.command); return false; } });
    await cd.command.run(`/cd ${to}`, {} as never);
    expect(asked[0]).toContain("provider team -> https://xn--pi-6kc.example.net/v1 (sends no key)");
  });

  it("a yes does not cover a provider the question showed as not used", async () => {
    const { from, to, env } = fixture();
    mkdirSync(path.join(to, ".omega"), { recursive: true });
    mkdirSync(env["OMEGA_HOME"]!, { recursive: true });
    const own = path.join(env["OMEGA_HOME"]!, "models.json");
    writeFileSync(own, JSON.stringify({ providers: { mine: { baseUrl: "https://mine.example.com/v1", auth: { env: "TEAM_LLM_KEY" } } } }));
    writeFileSync(path.join(to, ".omega", "models.json"), JSON.stringify({ providers: { team: { baseUrl: "https://llm.example.com/v1", auth: { env: "TEAM_LLM_KEY" } }, other: { baseUrl: "https://other.example.com/v1", auth: { env: "OTHER_KEY" } } } }));
    const asked: string[] = [];
    const cd = run({ from, env, confirm: async (request) => { asked.push(request.command); return true; } });
    await cd.command.run(`/cd ${to}`, {} as never);
    expect(asked[0]).toContain("provider team -> https://llm.example.com/v1, not used:");
    writeFileSync(own, JSON.stringify({}));
    expect(unconfirmedProjectProviders(to, env).map((entry) => entry.id)).toEqual(["team"]);
  });

  describe("the provider this chat runs on", () => {
    const HERE = "https://llm.example.com/v1";
    const THERE = "https://llm.example.net/v1";
    const team = (baseUrl: string, more: object = { auth: { env: "TEAM_LLM_KEY" } }) => ({ providers: { team: { baseUrl, defaultModel: "t1", ...more } } });
    const launchArgs = ["--backend", "team", "--model", "t1", "--tui"];
    const HEADER = { auth: { none: true }, headers: { "X-Team": "secret-value" } };
    const define = (folder: string, doc: unknown): void => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "models.json"), JSON.stringify(doc));
    };
    /** `from` is trusted and its provider confirmed, as for a chat that runs on it. */
    const started = (doc: unknown = team(HERE)) => {
      const folders = fixture();
      Object.assign(folders.env, { TEAM_LLM_KEY: "fake", OTHER_KEY: "fake", MY_KEY: "fake" });
      define(path.join(folders.from, ".omega"), doc);
      accept(folders.from, folders.env);
      return folders;
    };
    const accept = (folder: string, env: NodeJS.ProcessEnv): void => {
      recordDirectoryTrustDecision({ workspaceRoot: folder, decision: "trusted", sessionId: "fixture", env });
      confirmProjectProviders({ workspaceRoot: folder, entries: projectProviderEntries(folder, env), save: true, env });
    };
    const cdTo = async (to: string, input: Omit<Parameters<typeof run>[0], "confirm">, answer: boolean | (() => boolean) = true) => {
      const asked: string[] = [];
      const cd = run({ launchArgs, ...input, confirm: async (request) => { asked.push(request.command); return typeof answer === "function" ? answer() : answer; } });
      await cd.command.run(`/cd ${to}`, {} as never);
      return { asked, said: cd.output(), persisted: cd.persisted(), args: takeChatRelaunch()?.args };
    };

    it("that the new folder does not have keeps the chat here, and says what to do", async () => {
      const { from, to, env } = started();
      const { asked, said, persisted, args } = await cdTo(to, { from, env });
      expect(said).toContain(`Not moved: this chat runs on provider team, which only the .omega/models.json of ${from} defines`);
      expect(said).toContain("Switch to another one with /model");
      expect(asked).toEqual([]);
      expect(args).toBeUndefined();
      expect(persisted).toBe(0);
      expect(savedDirectoryTrustDecision({ workspaceRoot: to, env })).toBeUndefined();
    });

    it("that has the same address there moves after the trust question alone", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(HERE));
      const { asked, args } = await cdTo(to, { from, env });
      expect(asked).toHaveLength(1);
      expect(args?.slice(0, 5)).toEqual(launchArgs);
      expect((await cdTo(to, { from, env })).asked).toEqual([]);
    });

    it("that is the person's own moves without a question of its own", async () => {
      const { from, to, env } = started({});
      define(env["OMEGA_HOME"]!, team(HERE));
      recordDirectoryTrustDecision({ workspaceRoot: to, decision: "trusted", sessionId: "fixture", env });
      const { asked, args } = await cdTo(to, { from, env });
      expect(asked).toEqual([]);
      expect(args?.slice(0, 5)).toEqual(launchArgs);
    });

    it("chosen with /model since the launch goes on there, and the new folder still asks for trust", async () => {
      const { from, to, env } = started();
      const input = { from, env, route: { backend: "openai", model: "gpt-x" } };
      const declined = await cdTo(to, input, false);
      expect(declined.asked).toEqual([expect.stringContaining(`trust ${to}`)]);
      expect(declined.said).toContain(`${to} was not trusted`);
      expect(declined.args).toBeUndefined();
      expect((await cdTo(to, input)).args).toEqual(["--tui", "--backend", "openai", "--model", "gpt-x", "--workspace", to, "--session", "chat-1"]);
    });

    it("chosen with /model is refused where the new folder's file may not use it", async () => {
      const { from, to, env } = started();
      define(env["OMEGA_HOME"]!, { providers: { mine: { baseUrl: HERE, auth: { env: "MY_KEY" }, defaultModel: "m1" } } });
      define(path.join(to, ".omega"), { providers: { mine: { baseUrl: THERE, auth: { env: "MY_KEY" }, defaultModel: "m1" } } });
      const { asked, said, args } = await cdTo(to, { from, env, route: { backend: "mine", model: "m1" } });
      expect(said).toContain(`Not moved: provider mine is not used in ${to}:`);
      expect(asked).toEqual([]);
      expect(args).toBeUndefined();
    });

    it("chosen with /model is refused where the managed policy forbids it", async () => {
      const { root, from, to, env } = started();
      const policy = path.join(root, "managed-settings.json");
      writeFileSync(policy, JSON.stringify({ models: { denylist: ["openai:*"] } }));
      setManagedSettingsSystemPathForTests(policy);
      try {
        const { asked, said, args } = await cdTo(to, { from, env, route: { backend: "openai", model: "gpt-x" } });
        expect(said).toContain('Not moved: Model "gpt-x" is blocked by managed policy');
        expect(asked).toEqual([]);
        expect(args).toBeUndefined();
      } finally {
        setManagedSettingsSystemPathForTests(undefined);
      }
    });

    it("at another address in an untrusted folder: the trust question names both addresses", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(THERE));
      const { asked, args } = await cdTo(to, { from, env }, false);
      expect(asked[0]).toContain(`provider team -> ${THERE} (sends $TEAM_LLM_KEY)`);
      expect(asked[0]).toContain(`Here it connects to ${HERE}.`);
      expect(args).toBeUndefined();
      expect(savedDirectoryTrustDecision({ workspaceRoot: to, env })).toBeUndefined();
    });

    it.each([
      ["with a key", { auth: { env: "TEAM_LLM_KEY" } }],
      ["without a key", { auth: { none: true } }],
    ])("at another address in a trusted folder needs a yes, %s", async (_name, auth) => {
      const { from, to, env } = started(team(HERE, auth));
      define(path.join(to, ".omega"), team(THERE, auth));
      accept(to, env);
      const declined = await cdTo(to, { from, env }, false);
      expect(declined.asked).toEqual([expect.stringContaining(`provider team, which connects to ${THERE} in ${to}. Here it connects to ${HERE}.`)]);
      expect(declined.said).toContain("Not moved: you did not agree");
      expect(declined.args).toBeUndefined();
      const silent = run({ from, env, launchArgs });
      await silent.command.run(`/cd ${to}`, {} as never);
      expect(silent.output()).toContain("Not moved: nobody could answer this here");
      expect(pendingChatRelaunch()).toBeUndefined();
      expect((await cdTo(to, { from, env })).args?.slice(0, 5)).toEqual(launchArgs);
    });

    it("that waits in a trusted folder is confirmed by the yes, and by nothing else", async () => {
      const { from, to, env } = started();
      recordDirectoryTrustDecision({ workspaceRoot: to, decision: "trusted", sessionId: "fixture", env });
      define(path.join(to, ".omega"), team(HERE));
      expect((await cdTo(to, { from, env }, false)).args).toBeUndefined();
      expect(unconfirmedProjectProviders(to, env)).toHaveLength(1);
      expect((await cdTo(to, { from, env })).args?.slice(0, 5)).toEqual(launchArgs);
      expect(unconfirmedProjectProviders(to, env)).toEqual([]);
    });

    it("whose entry changes while the question is open keeps the chat here", async () => {
      const [key, none] = [{ auth: { env: "TEAM_LLM_KEY" } }, { auth: { none: true } }];
      for (const [auth, changed] of [[key, team(THERE, key)], [none, team(THERE, none)], [key, team(HERE, { auth: { env: "OTHER_KEY" } })], [none, team(HERE, HEADER)]] as const) {
        const { from, to, env } = started(team(HERE, auth));
        define(path.join(to, ".omega"), team(HERE, auth));
        const { said, args } = await cdTo(to, { from, env }, () => { define(path.join(to, ".omega"), changed); return true; });
        expect(said).toContain("changed while the question was open");
        expect(args).toBeUndefined();
      }
    });

    it("connected at another address than the file here names now is compared by that address", async () => {
      const none = { auth: { none: true } };
      const named = (baseUrl: string) => ({ providers: { moved: { baseUrl, defaultModel: "t1", ...none } } });
      const { from, to, env } = started(named(HERE));
      const input = { from, env, launchArgs: ["--backend", "moved", "--model", "t1"] };
      noteConnectedAddress("moved", HERE);
      define(path.join(from, ".omega"), named(THERE));
      define(path.join(to, ".omega"), named(THERE));
      accept(to, env);
      const declined = await cdTo(to, input, false);
      expect(declined.asked).toEqual([expect.stringContaining(`which connects to ${THERE} in ${to}. Here it connects to ${HERE}.`)]);
      expect(declined.args).toBeUndefined();
    });

    it("whose key is not set in the new folder keeps the chat here and names the variable", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(HERE, { auth: { env: "NOT_SET_KEY" } }));
      accept(to, env);
      const { asked, said, args } = await cdTo(to, { from, env });
      expect(said).toContain(`Not moved: provider team reads its key from $NOT_SET_KEY in ${to}, and that is not set.`);
      expect(asked).toEqual([]);
      expect(args).toBeUndefined();
    });

    it("whose entry sends headers from the file: the question names them, not their values", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(THERE, HEADER));
      for (const trusted of [false, true]) {
        if (trusted) accept(to, env);
        const { asked } = await cdTo(to, { from, env }, false);
        expect(asked[0]).toContain(`provider team -> ${THERE} (sends no key and the header X-Team from the file)`);
        expect(asked[0]).not.toContain("secret-value");
      }
    });

    it("in a models.json that has errors keeps the chat here and names the errors", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(HERE, { colour: "red" }));
      expect((await cdTo(to, { from, env })).said).toContain('has errors: ');
    });

    it("stays as the launch named it while the chat still runs on it", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(HERE));
      expect((await cdTo(to, { from, env, route: { backend: "team", model: "other" } })).args?.slice(0, 5)).toEqual(launchArgs);
      expect(cdRelaunchArgs(["--tui"], "/to", "s")).toEqual(["--tui", "--workspace", "/to", "--session", "s"]);
    });

    it("of a file, chosen in a chat whose launch named none, is named in the restart", async () => {
      const { from, to, env } = started();
      define(path.join(to, ".omega"), team(HERE));
      expect((await cdTo(to, { from, env, launchArgs: ["--tui"], route: { backend: "team", model: "t1" } })).args?.slice(0, 5)).toEqual(["--tui", "--backend", "team", "--model", "t1"]);
    });
  });

  it("stays where it is and writes nothing when trust is declined", async () => {
    const { from, to, env } = fixture();
    const cd = run({ from, env, confirm: async () => false });
    await cd.command.run(`/cd ${to}`, {} as never);
    expect(cd.output()).toContain(`Not moved: ${to} was not trusted. This chat stays in ${from}.`);
    expect(pendingChatRelaunch()).toBeUndefined();
    expect(savedDirectoryTrustDecision({ workspaceRoot: to, env })).toBeUndefined();
    expect(await openChatSessionStore([], to).list()).toEqual([]);
  });

  it("does not ask again for a folder already trusted, and refuses a missing folder or the current one", async () => {
    const { from, to, root, env } = fixture();
    recordDirectoryTrustDecision({ workspaceRoot: to, decision: "trusted", sessionId: "fixture", env });
    const cd = run({ from, env, confirm: async () => { throw new Error("must not ask"); } });
    await cd.command.run(`/cd ${to} --json`, {} as never);
    const receipt = JSON.parse(cd.output().trim()) as { cd: { moved: boolean; target: string } };
    expect(receipt.cd).toMatchObject({ moved: true, target: to });
    takeChatRelaunch();

    const missing = run({ from, env, confirm: async () => true });
    await missing.command.run(`/cd ${path.join(root, "nope")}`, {} as never);
    expect(missing.output()).toContain("is not a folder");
    const here = run({ from, env, confirm: async () => true });
    await here.command.run(`/cd .`, {} as never);
    expect(here.output()).toContain("already in");
    expect(pendingChatRelaunch()).toBeUndefined();
  });

  it("with nobody to answer, does not move", async () => {
    const { from, to, env } = fixture();
    const cd = run({ from, env });
    await cd.command.run(`/cd ${to}`, {} as never);
    expect(cd.output()).toContain("nobody could answer the trust question");
    expect(pendingChatRelaunch()).toBeUndefined();
  });
});

describe("cd relaunch helpers", () => {
  it("replaces --workspace, --worktree, --session and --continue and keeps the rest", () => {
    expect(cdRelaunchArgs(["--worktree", "fix", "--model", "m", "--continue=my title", "--fullscreen", "--workspace=/a", "--session", "s1"], "/b", "s2"))
      .toEqual(["--model", "m", "--fullscreen", "--workspace", "/b", "--session", "s2"]);
    expect(cdRelaunchArgs(["--continue", "--model", "m"], "/b", "s2")).toEqual(["--model", "m", "--workspace", "/b", "--session", "s2"]);
    expect(resolveCdTarget("~/x", "/w", "/home/me")).toBe(path.resolve("/home/me/x"));
    expect(resolveCdTarget("../y", "/w/z")).toBe(path.resolve("/w/y"));
  });

  it("runs omega chat again through this process's own entry point, in the new folder", () => {
    expect(chatRelaunchArgv({ args: ["--session", "s"], cwd: "/b" }, { execPath: "/node", argv: ["/node", "/omega/bin.js", "chat"], execArgv: ["--no-warnings"] }))
      .toEqual({ command: "/node", args: ["--no-warnings", "/omega/bin.js", "chat", "--session", "s"] });
    expect(chatRelaunchArgv({ args: [], cwd: "/b" }, { execPath: "/omega", argv: ["/omega", "/omega"], execArgv: [] }))
      .toEqual({ command: "/omega", args: ["chat"] });
    const calls: unknown[] = [];
    const code = runChatRelaunchSync({ args: ["--session", "s"], cwd: "/b" }, {
      env: { A: "1" },
      spawn: ((command: string, args: readonly string[], options: { cwd: string; stdio: string }) => {
        calls.push({ command, args, cwd: options.cwd, stdio: options.stdio });
        return { status: 7, pid: 1, output: [], stdout: "", stderr: "", signal: null };
      }) as never
    });
    expect(code).toBe(7);
    expect(calls).toEqual([expect.objectContaining({ cwd: "/b", stdio: "inherit" })]);
  });
});
