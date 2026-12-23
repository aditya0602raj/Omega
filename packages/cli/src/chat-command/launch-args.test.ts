import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { chatAttachmentArguments, chatPromptArgument, expandBackendModelArgument, flagsLeftOutLines, joinedSession, pluginDirectoriesFromChatArgs, separateFlagValues, singleTurnInput, splitAtPromptText, splitBackendAndModelFlags } from "./launch-args.js";
import { chatArgsWithResume, CHAT_TUI_BOOL_FLAGS, CHAT_TUI_VALUE_FLAGS, chatLaunchError, unknownChatTuiFlags } from "./tui-routing.js";

describe("expandBackendModelArgument: the glued form and the echo model", () => {
  it("reads --backend=x and --model=x as --backend x and --model x, and leaves prompt text after -- alone", () => {
    expect(expandBackendModelArgument(["--backend=echo", "hi"])).toEqual(["--backend", "echo", "hi"]);
    expect(expandBackendModelArgument(["--model=openai:gpt-4o"])).toEqual(["--backend", "openai", "--model", "gpt-4o"]);
    expect(expandBackendModelArgument(["--backend="])).toEqual(["--backend="]);
    expect(expandBackendModelArgument(["--", "--model=echo"])).toEqual(["--", "--model=echo"]);
  });

  it("--model echo names the echo backend, so a saved backend does not answer for it", () => {
    expect(expandBackendModelArgument(["--model", "echo"])).toEqual(["--backend", "echo", "--model", "echo"]);
    expect(expandBackendModelArgument(["--backend", "groq", "--model", "echo"])).toEqual(["--backend", "groq", "--model", "echo"]);
  });
});

describe("chatPromptArgument", () => {
  it("collects the positional tokens into one prompt and keeps the flags", () => {
    expect(chatPromptArgument(["--json", "hello"])).toEqual({ text: "hello", rest: ["--json"] });
    expect(chatPromptArgument(["--json", "summarise", "this", "repo"])).toEqual({ text: "summarise this repo", rest: ["--json"] });
  });

  it("never takes a value flag's value as the prompt", () => {
    expect(chatPromptArgument(["--model", "gpt-5", "--backend", "openai", "--json", "hi there"])).toEqual({
      text: "hi there",
      rest: ["--model", "gpt-5", "--backend", "openai", "--json"]
    });
    expect(chatPromptArgument(["--continue=release notes"])).toBeUndefined();
    expect(chatPromptArgument(["--model=gpt-5", "hi"])).toEqual({ text: "hi", rest: ["--model=gpt-5"] });
  });

  it("reads the word after a bare --continue as the prompt for the continued session", () => {
    expect(chatPromptArgument(["--continue", "fix the failing test"])).toEqual({ text: "fix the failing test", rest: ["--continue"] });
    expect(chatPromptArgument(["--continue=parser fix", "and add a test"])).toEqual({ text: "and add a test", rest: ["--continue=parser fix"] });
  });

  it("returns undefined when there is no prompt", () => {
    expect(chatPromptArgument([])).toBeUndefined();
    expect(chatPromptArgument(["--json", "--backend", "echo"])).toBeUndefined();
    expect(chatPromptArgument(["--json", "  "])).toBeUndefined();
  });

  it("treats every token after -- as positional prompt text, even when starting with -", () => {
    expect(chatPromptArgument(["--json", "--events", "--", "- You are given a PyTorch state dictionary"])).toEqual({
      text: "- You are given a PyTorch state dictionary",
      rest: ["--json", "--events"]
    });
    expect(chatPromptArgument(["--json", "--", "--not-a-flag", "rest"])).toEqual({
      text: "--not-a-flag rest",
      rest: ["--json"]
    });
  });

  it("yields the prompt as the only line of input", async () => {
    const lines: string[] = [];
    for await (const line of singleTurnInput("hello")) {
      lines.push(line);
    }
    expect(lines).toEqual(["hello"]);
  });
});

describe("separateFlagValues", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "omega-joined-flags-"));
  const jsonFile = path.join(folder, "store.json");
  const textFile = path.join(folder, "notes.txt");
  writeFileSync(jsonFile, "[]");
  writeFileSync(textFile, "notes");
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  // Flags with a rule of their own; every other flag takes any value.
  const values = new Map<string, readonly [good: readonly string[], unusable: readonly string[]]>([
    ["--max-turns", [["1", "5"], ["abc", "0", "-1", "1.5", "5 is what?"]]],
    ["--context-window", [["8000"], ["8k", "0"]]],
    ["--max-output-tokens", [[], ["500", "many"]]],
    ["--token-budget", [["100", "0.5"], ["0", "lots"]]],
    ["--cost-budget-usd", [["0.01"], ["$1", "0"]]],
    ["--max-retries", [["0", "3"], ["-1", "often"]]],
    ["--effort", [[], ["low", "loud"]]],
    ["--reasoning-effort", [[], ["high"]]],
    ["--context-repair-policy-record-store", [[jsonFile], ["/no/such/store.json", textFile, folder]]],
    ["--context-store", [[jsonFile, path.join(folder, "new", "contexts.json")], [textFile, folder, path.join(textFile, "x.json")]]],
    ["--memory-store", [[path.join(folder, "new", "memory.json")], [folder, path.join(textFile, "x.json")]]],
    ["--session-store", [[path.join(folder, "sessions.json")], [path.join(textFile, "x.json")]]],
    ["--atif-path", [[textFile, path.join(folder, "run.json")], [folder, path.join(textFile, "x.json")]]],
    ["--workspace", [[], ["/tmp", "/no/such/folder"]]],
    ["--forged-tool-store", [[], ["tools.json"]]],
    ["--session", [[], []]], // read by joinedSession, below
  ]);

  it("gives every flag that takes a value the same two arguments in both forms", () => {
    expect(CHAT_TUI_VALUE_FLAGS.length).toBeGreaterThan(50);
    for (const flag of CHAT_TUI_VALUE_FLAGS) {
      for (const value of values.get(flag)?.[0] ?? ["a=b c"]) {
        expect(separateFlagValues([`${flag}=${value}`, "hi"]), flag).toEqual([flag, value, "hi"]);
        expect(flagsLeftOutLines([`${flag}=${value}`], "/here"), `${flag}=${value}`).toEqual([]);
      }
    }
  });

  it("takes out a value the flag cannot use, and names it in one line", () => {
    for (const [flag, [, unusable]] of values) {
      for (const value of unusable) {
        const args = ["--json", `${flag}=${value}`, "hi"];
        expect(separateFlagValues(args), args[1]).toEqual(["--json", "hi"]);
        const lines = flagsLeftOutLines(args, "/here");
        expect(lines, args[1]).toHaveLength(1);
        expect(lines[0]).toContain(`omega chat: ${flag}=<value> was left out: `);
        expect(lines[0]).toMatch(new RegExp(` Write ${flag}[= ]<[a-z]+>\\.\\n$`, "u"));
      }
    }
    expect(flagsLeftOutLines(["--workspace=/other"], "/here")[0]).toContain("This chat works in /here. Write --workspace <dir>.");
  });

  it("takes out a value that starts with - where 1.9 ignored the joined form, and leaves the others to their readers", () => {
    for (const flag of ["--max-turns", "--model", "--session", "--trust-directory", "--workspace"]) {
      for (const value of ["--json", "-1"]) {
        expect(separateFlagValues([`${flag}=${value}`, "hi"]), flag).toEqual(["hi"]);
        expect(flagsLeftOutLines([`${flag}=${value}`], "/here")[0], flag).toContain(`omega chat: ${flag}=<value> was left out: its value reads as another flag.`);
      }
    }
    for (const flag of ["--sandbox-network", "--permission-profile", "--sandbox-egress-allowlist", "--user", "--timeout"]) {
      expect(separateFlagValues([`${flag}=-1`]), flag).toEqual([`${flag}=-1`]);
    }
    expect(chatLaunchError(["--user=--json"], {})).toBeUndefined(); // 1.9 ran it for a user of that name
    for (const flag of ["--sandbox-network", "--permission-profile", "--max-budget-usd", "--worktree", "--verify-gate", "--from", "--timeout"]) {
      expect(separateFlagValues([`${flag}=--json`]), flag).toEqual([`${flag}=--json`]);
      expect(chatLaunchError([`${flag}=--json`], {}), flag).toMatchObject({ exitCode: 1 });
    }
  });

  it("takes out --continue= with no title, which 1.9 did not read as --continue", () => {
    for (const token of ["--continue=", "--continue=  "]) {
      expect(separateFlagValues([token, "hi"])).toEqual(["hi"]);
      expect(flagsLeftOutLines([token], "/here")).toEqual([expect.stringContaining("omega chat: --continue=<title> was left out: its title is empty.")]);
    }
  });

  it("joinedSession reads --session=<id> and --continue=<title>, which count only for a saved session", () => {
    expect(separateFlagValues(["--session=s1", "hi"])).toEqual(["--session=s1", "hi"]);
    expect(joinedSession(["--json", "--session=s1", "hi"])).toEqual({ args: ["--json", "hi"], id: "s1", titled: false });
    expect(joinedSession(["--continue=notes"])).toEqual({ args: ["--continue=notes"], titled: true });
    for (const args of [["--session", "s1"], ["--session=s1", "--session", "s2"], ["--session="], ["--continue="], ["--continue", "notes"]]) {
      expect(joinedSession(args), args.join(" ")).toEqual({ args, titled: false });
    }
  });

  it("takes the joined form out when the flag is there in two words too, where 1.9 ignored it", () => {
    const args = ["--max-turns=5", "--max-turns", "3", "--workspace=/a", "--workspace", "/b", "--session=a", "--session", "b", "--model=--json", "--model", "m"];
    expect(separateFlagValues(args)).toEqual(["--max-turns", "3", "--workspace", "/b", "--session", "b", "--model", "m"]);
    expect(flagsLeftOutLines(args, "/b")).toEqual([]);
    const both = ["--plugin-dir=a", "--plugin-dir", "b", "--worktree=c", "--worktree", "d"];
    expect(separateFlagValues(both)).toEqual(both);
  });

  it("says that a switch with a value is not on, unless the value says off or the switch is there too", () => {
    for (const flag of CHAT_TUI_BOOL_FLAGS.filter((name) => name !== "--continue")) {
      expect(flagsLeftOutLines([`${flag}=true`], "/here"), flag).toEqual([`omega chat: ${flag}=<value> is not on: this flag takes no value. Write ${flag}.\n`]);
    }
    expect(flagsLeftOutLines(["--preaction-deny="], "/here")).toHaveLength(1);
    expect(flagsLeftOutLines(["--preaction-deny=false", "--json=1", "--json", "--continue=notes", "--", "--no-learning=1", "--max-turns=x"], "/here")).toEqual([]);
  });

  it("leaves everything else as it was typed", () => {
    for (const args of [
      ["--model", "x", "hi"],
      ["--modell=x"],
      ["--=x", "=x", "a=b", "-m=x"],
      ["--", "--model=x"],
      ["--model=", "--worktree=--json"],
      ...CHAT_TUI_BOOL_FLAGS.map((flag) => [`${flag}=true`]),
    ]) {
      expect(separateFlagValues(args), args.join(" ")).toEqual(args);
    }
    expect(unknownChatTuiFlags(separateFlagValues(["--modell=x"]))).toEqual(["--modell"]);
  });

  it("a value that is missing or reads as another flag is refused in both forms", () => {
    for (const args of [["--model="], ["--model", ""], ["--sandbox-network=--json"], ["--model", "--json"], ["--session= "]]) {
      expect(chatLaunchError(separateFlagValues(args), {}), args.join(" ")).toMatchObject({ exitCode: 1 });
    }
    expect(chatLaunchError(separateFlagValues(["--image=--odd.png"]), {})).toBeUndefined();
  });
});

describe("splitAtPromptText", () => {
  it("gives the flags before -- and the prompt text after it", () => {
    expect(splitAtPromptText(["--json", "hi"])).toEqual({ flags: ["--json", "hi"], promptText: [] });
    expect(splitAtPromptText(["--json", "--", "--model=x", "--", "y"])).toEqual({ flags: ["--json"], promptText: ["--", "--model=x", "--", "y"] });
  });

  it("no flag in the prompt text refuses the launch, and an empty prompt still does", () => {
    for (const flag of [...CHAT_TUI_VALUE_FLAGS, "--nope", "--provider"]) {
      for (const text of [[flag], [`${flag}=`], [`${flag}=x`], [flag, "x"]]) {
        expect(chatLaunchError(["--", ...text], {}), text.join(" ")).toBeUndefined();
      }
    }
    expect(chatLaunchError(["--", ""], {})).toMatchObject({ exitCode: 2 });
  });
});

describe("chatAttachmentArguments", () => {
  it("extracts repeatable image and file flags without changing their order", () => {
    expect(chatAttachmentArguments(["--json", "--image", "one.png", "look", "--attach=notes.pdf", "--image", "two.webp"]))
      .toEqual({
        rest: ["--json", "look"],
        attachments: [
          { kind: "image", path: "one.png" },
          { kind: "file", path: "notes.pdf" },
          { kind: "image", path: "two.webp" },
        ],
      });
  });
});


describe("pluginDirectoriesFromChatArgs", () => {
  it("resolves repeatable plugin directories against the workspace", () => {
    expect(pluginDirectoriesFromChatArgs(["--plugin-dir", "plugins/demo", "--plugin-dir=/tmp/dev"], "/workspace")).toEqual([
      "/workspace/plugins/demo",
      "/tmp/dev"
    ]);
  });
});

describe("expandBackendModelArgument", () => {
  it("turns --model <backend>:<model> into --backend and --model", () => {
    expect(expandBackendModelArgument(["--json", "--model", "openai:gpt-4o-mini"])).toEqual([
      "--json",
      "--backend",
      "openai",
      "--model",
      "gpt-4o-mini"
    ]);
    expect(expandBackendModelArgument(["--model", "ollama:qwen2.5:3b"])).toEqual(["--backend", "ollama", "--model", "qwen2.5:3b"]);
  });

  it("leaves an explicit --backend, a bare id and an unknown prefix alone", () => {
    const withBackend = ["--backend", "ollama", "--model", "qwen2.5:3b"];
    expect(expandBackendModelArgument(withBackend)).toBe(withBackend);
    const bare = ["--model", "gpt-4o-mini"];
    expect(expandBackendModelArgument(bare)).toBe(bare);
    const unknown = ["--model", "qwen2.5:3b"];
    expect(expandBackendModelArgument(unknown)).toBe(unknown);
  });
});

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(here, "..", "..", "dist", "index.js");

/** The built CLI with no credentials in reach: an empty HOME and only PATH inherited. */
describe.skipIf(!existsSync(bin))("omega chat --json from a script (built CLI, no credentials)", () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "omega-chat-json-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  // These tests only wait for a program to end, so the worker would stay silent until the last one is done.
  // Vitest gives up on a worker that is silent for sixty seconds.
  afterEach(() => new Promise<void>((resolve) => { setImmediate(resolve); }));

  const run = (args: string[], extraEnv: Record<string, string> = {}, input = ""): { status: number | null; stdout: string; stderr: string; home: string } => {
    const home = mkdtempSync(path.join(scratch, "home-"));
    const cwd = mkdtempSync(path.join(scratch, "cwd-"));
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd,
      encoding: "utf8",
      input,
      timeout: 120_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, NO_COLOR: "1", OMEGA_NO_UPDATE_CHECK: "1", NODE_NO_WARNINGS: "1", ...extraEnv }
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, home };
  };
  const records = (stdout: string): Array<Record<string, unknown>> =>
    stdout
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  it("a positional prompt is answered: one JSON turn record, exit 0", () => {
    const result = run(["chat", "--json", "--backend", "echo", "hello"]);
    expect(result.status, result.stderr).toBe(0);
    const turns = records(result.stdout);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ turn: 1, input: "hello" });
    expect(String(turns[0]!.content)).toContain("Echo: hello");
    expect(String(turns[0]!.content)).not.toContain("/login");
  }, 150_000);

  it("what follows -- is the prompt, whatever flag it spells", () => {
    for (const text of ["--workspace=x", "--workspace x", "--worktree=w", "--help", "--user= --spend-daily-usd 5 --timeout x"]) {
      const result = run(["chat", "--json", "--backend", "echo", "--", ...text.split(" ")]);
      expect(result.status, `${text}: ${result.stdout}${result.stderr}`).toBe(0);
      expect(records(result.stdout)).toEqual([expect.objectContaining({ turn: 1, input: text })]);
    }
    // The start before the chat reads no flag there either: the checks that a help page skips are made.
    const refused = run(["chat", "--backend", "echo", "--", "--help"], { OMEGA_PROFILE: "../x" });
    expect(refused.status, refused.stdout).toBe(2);
    expect(refused.stderr).toContain("OMEGA_PROFILE");
  }, 300_000);

  it("--json --model echo is an explicit quiet offline choice", () => {
    const result = run(["chat", "--json", "--model", "echo", "hello"]);
    expect(result.status, result.stderr).toBe(0);
    const turns = records(result.stdout);
    expect(turns).toHaveLength(1);
    expect(String(turns[0]!.content)).toBe("Echo: hello");
    expect(result.stdout).not.toContain("No model is connected");
    expect(result.stdout).not.toContain("/login to connect a model");
  }, 150_000);

  it("--model <vendor>:<model> with no key fails with JSON naming the key, exit 1, never echo", () => {
    const result = run(["chat", "--json", "--model", "openai:gpt-4o-mini", "hello"]);
    expect(result.status).toBe(1);
    const [record] = records(result.stdout);
    expect(JSON.stringify(record)).toContain("OPENAI_API_KEY");
    expect(result.stdout).not.toContain("Echo:");
    // The detail keeps the whole key-file path, however long the home directory (it was cut at 180 characters).
    const detail = String((record!.setupRequired as Record<string, unknown>).detail);
    expect(result.home.length).toBeGreaterThan(20);
    expect(detail.endsWith(`${result.home}/.omega/openai.key.`)).toBe(true);
    // The last record says the message was not sent and gives shell commands: there is no session for
    // setup mode's /retry-start or /exit.
    const last = records(result.stdout).at(-1)!;
    expect(last).toMatchObject({
      turn: 1,
      input: "hello",
      recovery: {
        protocol: "omega-chat-one-shot-startup-failure/v0",
        status: "not-sent",
        fix: "run `omega setup` (or set OPENAI_API_KEY), then run this command again.",
        next: ["omega login openai --api-key", "omega setup"]
      }
    });
    expect(result.stdout).not.toContain("startupRemediationBlock");
    expect(JSON.stringify(last)).not.toMatch(/\/retry-start|\/exit/u);
  }, 150_000);

  it("--json with no key: neither record names a slash command (the first one was setup mode's 28 KB receipt with /retry)", () => {
    for (const model of ["openai/gpt-4o-mini", "anthropic/claude-sonnet-4-5", "gemini/gemini-2.5-flash", "openai:gpt-4o-mini"]) {
      const result = run(["chat", "--json", "--model", model, "hello"]);
      expect(result.status, result.stdout).toBe(1);
      const all = records(result.stdout);
      expect(all, result.stdout).toHaveLength(2);
      expect(all[0]!.setupRequired).toMatchObject({
        protocol: "omega-chat-one-shot-setup-required/v0",
        status: "setup-required",
        cause: "startup-auth-failure"
      });
      expect(Object.keys(all[0]!)).toEqual(["setupRequired"]);
      // Paths are not commands: the scratch directory (and its realpath) is taken out before looking for `/word`.
      const text = [scratch, realpathSync(scratch)].reduce((out, dir) => out.split(dir).join("<scratch>"), result.stdout);
      expect(text, model).not.toMatch(/(^|[\s"'`(|[])\/[a-z][a-z-]*/mu);
      expect(result.stdout.length, model).toBeLessThan(2_000);
    }
  }, 300_000);

  it("--backend bedrock with no --model says to pass one, not to run `omega setup` and the same command again", () => {
    const human = run(["chat", "--backend", "bedrock", "hello"]);
    expect(human.status).toBe(1);
    expect(human.stdout).toMatch(/next +omega chat --backend bedrock --model <id>/u);
    const json = run(["chat", "--json", "--backend", "bedrock", "hello"]);
    expect(records(json.stdout)[0]!.setupRequired).toMatchObject({ backend: "bedrock", model: "<id>" });
    expect(records(json.stdout).at(-1)).toMatchObject({ recovery: { fix: "next: omega chat --backend bedrock --model <id>", next: [] } });
    expect(`${human.stdout}${json.stdout}`).not.toMatch(/omega setup|--model bedrock/u);
  }, 150_000);

  it("--model <vendor>/<model> with no key names that vendor, never echo, and a command that stores its key", () => {
    const json = run(["chat", "--json", "--model", "openai/gpt-4o-mini", "hello"]);
    expect(json.status).toBe(1);
    const setup = records(json.stdout)[0]!.setupRequired as Record<string, unknown>;
    expect(setup).toMatchObject({ backend: "openai", model: "openai/gpt-4o-mini" });
    expect(String(setup.detail)).toContain("Store one with `omega login openai --api-key`, or set OPENAI_API_KEY.");
    expect(json.stdout).not.toContain("providers add");
    expect(records(json.stdout).at(-1)).toMatchObject({ recovery: { next: ["omega login openai --api-key", "omega setup"] } });
    const human = run(["chat", "--model", "openai/gpt-4o-mini", "hello"]);
    expect(human.status).toBe(1);
    expect(human.stdout).toContain("⚠ Omega can't chat yet: openai could not start — No openai credential is configured here.");
    expect(human.stdout).toContain("Fix: run `omega setup` (or set OPENAI_API_KEY), then run this command again.");
    expect(`${human.stdout}${json.stdout}`).not.toMatch(/echo could not start|"backend":"echo"/u);
    // The resolver's code stays in the JSON detail for scripts; the human line starts at the words.
    expect(human.stdout).not.toContain("no_credential");
  }, 150_000);

  it("--backend gateway with no OMEGA_MODEL_BASE_URL and the prompt piped in names the endpoint as the fix", () => {
    // The piped start opens the startup shell, which said "run `omega setup` in another terminal, then type
    // /retry-start here". Neither sets the endpoint, and a variable set in another terminal does not reach this chat.
    const piped = run(["chat", "--backend", "gateway"], {}, "what is in notes.txt?\n");
    expect(piped.stdout).toContain("Omega can't chat yet: gateway could not start — The gateway backend needs an OpenAI-compatible endpoint");
    expect(piped.stdout).toContain("Fix: /exit, then set OMEGA_MODEL_BASE_URL to an OpenAI-compatible endpoint (and OMEGA_MODEL_API_KEY when it needs a key) and start omega chat again.");
    expect(piped.stdout).not.toContain("omega setup` in another terminal");
  }, 150_000);

  it("OMEGA_CHAT_LIVE with no OMEGA_MODEL_BASE_URL names the gateway it selected, never echo", () => {
    // chat --help: "then OMEGA_CHAT_LIVE selects the gateway, which needs OMEGA_MODEL_BASE_URL". The start failed
    // naming "echo could not start", and --json recorded "backend":"echo".
    const human = run(["chat", "hello"], { OMEGA_CHAT_LIVE: "1" });
    expect(human.status).toBe(1);
    expect(human.stdout).toContain("Omega can't chat yet: gateway could not start — The gateway backend needs an OpenAI-compatible endpoint");
    const json = run(["chat", "--json", "hello"], { OMEGA_CHAT_LIVE: "1" });
    expect(json.status).toBe(1);
    expect(records(json.stdout)[0]!.setupRequired).toMatchObject({ backend: "gateway" });
    expect(`${human.stdout}${json.stdout}`).not.toMatch(/echo could not start|"backend":"echo"/u);
    // The fix is the endpoint: `omega setup` and OMEGA_MODEL_API_KEY alone do not start the gateway.
    expect(human.stdout).toContain("Fix: set OMEGA_MODEL_BASE_URL to an OpenAI-compatible endpoint (and OMEGA_MODEL_API_KEY when it needs a key)");
    expect(human.stdout).not.toContain("omega setup");
    expect(records(json.stdout).at(-1)).toMatchObject({ recovery: { next: [], fix: expect.stringContaining("OMEGA_MODEL_BASE_URL") } });
  }, 150_000);

  it("--model with no backend fails with JSON, exit 1, never echo", () => {
    const result = run(["chat", "--json", "--model", "gpt-4o-mini", "hello"]);
    expect(result.status).toBe(1);
    const [record] = records(result.stdout);
    expect(JSON.stringify(record)).toContain("names no backend");
    // The hint is the <vendor>:<model> form this launch takes, not a registry route that goes elsewhere.
    expect(JSON.stringify(record)).toContain("--model <vendor>:gpt-4o-mini");
    expect(JSON.stringify(record)).not.toContain("<vendor>/<model>");
    expect(result.stdout).not.toContain("Echo:");
  }, 150_000);

  it("--backend=<name> that cannot start stops the chat: it names the backend, why, and what to do", () => {
    const result = run(["chat", "--backend=openai", "--model=gpt-4o-mini", "hello"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("⚠ Omega can't chat yet: openai could not start — No openai credential found.");
    expect(result.stdout).toContain("Fix: run `omega setup` (or set OPENAI_API_KEY), then run this command again.");
    expect(result.stdout).toContain("The message was not sent.");
  }, 150_000);

  it("--flag=value the chat cannot use: the run ends with 0 as without it, and stderr names the flag and the folder", () => {
    const result = run(["chat", "--backend=echo", "--max-turns=abc", "--continue=no such title", "--workspace=/no/such/folder", "hello"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Echo: hello");
    expect(result.stderr).toContain("omega chat: --max-turns=<value> was left out: it takes a whole number of 1 or more. Write --max-turns=<n>.\n");
    expect(result.stderr).toMatch(/--workspace=<value> was left out: .* This chat works in \S*cwd-\S+\. Write --workspace <dir>\.\n/u);
    expect(result.stderr).toContain("omega chat: --continue=<title> was left out, so this is a new session:");
  }, 150_000);

  // Without --json the prompt argument is still one turn with no session after it, so the screen never
  // offers setup mode's /retry-start, /now or /exit: it names the fix and exits 1.
  it("a human launch with no key says to run this command again after setup, once, exit 1", () => {
    const result = run(["chat", "--model", "openai:gpt-4o-mini", "hello"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("⚠ Omega can't chat yet: openai could not start — No openai credential found.");
    expect(result.stdout).toContain("Fix: run `omega setup` (or set OPENAI_API_KEY), then run this command again.");
    expect(result.stdout).toContain("The message was not sent.");
    expect(result.stdout.split("Omega can't chat yet").length).toBe(2);
    expect(result.stdout).not.toMatch(/\/retry-start|\/exit|\/now|Echo:/u);
  }, 150_000);

  it("a human launch with a model and no backend names the missing backend, not echo", () => {
    const result = run(["chat", "--model", "gpt-4o-mini", "hello"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("⚠ Omega can't chat yet: --model gpt-4o-mini names no backend, and none is configured");
    expect(result.stdout).toContain("start again with --model <vendor>:gpt-4o-mini");
    expect(result.stdout).not.toMatch(/echo could not start|<vendor>\/<model>|\/retry-start|Echo:/u);
  }, 150_000);
});

describe("splitBackendAndModelFlags", () => {
  it("reads --backend=<name> and --model=<id> as the two-word form", () => {
    expect(splitBackendAndModelFlags(["--backend=openai", "--model=gpt-4o-mini", "hi"])).toEqual(["--backend", "openai", "--model", "gpt-4o-mini", "hi"]);
  });

  it("leaves other flags, an empty value and everything after -- alone", () => {
    const args = ["--max-turns=3", "--backend=", "--", "--model=x"];
    expect(splitBackendAndModelFlags(args)).toEqual(args);
  });
});

describe("chatArgsWithResume", () => {
  it("reads --resume, with or without a title, as --continue", () => {
    expect(chatArgsWithResume(["--resume"])).toEqual(["--continue"]);
    expect(chatArgsWithResume(["--model", "m", "--resume", "release notes"])).toEqual(["--model", "m", "--continue", "release notes"]);
    expect(chatArgsWithResume(["--resume=release notes", "--json"])).toEqual(["--continue", "release notes", "--json"]);
  });

  it("leaves argv alone without the flag, after --, or when another flag already picks the session", () => {
    for (const args of [["-p", "hi"], ["--json", "--", "--resume"], ["--continue", "--resume"], ["--session", "s", "--resume"]]) {
      expect(chatArgsWithResume(args)).toEqual(args);
    }
  });
});
