import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelRequest } from "@omega/core";
import { describe, expect, it } from "vitest";
import { chooseAssistantContent } from "./assistant-content.js";
import {
  CHAT_COMMAND_QUIT_COMMANDS,
  CHAT_COMMAND_STOP_COMMANDS,
  isHomeControlCenterCommand,
} from "./commands.js";
import { chatCommand } from "../chat-command.js";
import { CHAT_TUI_BOOL_FLAGS, shouldRouteToChatTui, maybeRunChatTui, unknownChatTuiFlags, formatUnknownChatTuiFlagError } from "./tui-routing.js";

describe("chat-command components", () => {
  const stdout = { write: () => true };

  it("chooses the best completed assistant content without duplicating shorter runtime text", () => {
    expect(chooseAssistantContent("streamed", "")).toBe("streamed");
    expect(chooseAssistantContent("", "completed")).toBe("completed");
    expect(chooseAssistantContent("short", "completed final")).toBe("completed final");
    expect(chooseAssistantContent("already complete", "short")).toBe("already complete");
  });

  it("keeps loop command sets reusable outside the main chat loop", () => {
    expect(CHAT_COMMAND_QUIT_COMMANDS.has("/quit")).toBe(true);
    expect(CHAT_COMMAND_QUIT_COMMANDS.has(":q")).toBe(true);
    expect(CHAT_COMMAND_STOP_COMMANDS.has("/stop")).toBe(true);
    expect(CHAT_COMMAND_STOP_COMMANDS.has("/cancel")).toBe(true);
  });

  it("recognizes only bare home control center commands", () => {
    expect(isHomeControlCenterCommand("/home")).toBe(true);
    expect(isHomeControlCenterCommand("  /dashboard  ")).toBe(true);
    expect(isHomeControlCenterCommand("/menu")).toBe(true);
    expect(isHomeControlCenterCommand("/home status")).toBe(false);
    expect(isHomeControlCenterCommand("/unknown")).toBe(false);
  });

  it("routes the premium TUI only for explicit or eligible interactive sessions", () => {
    expect(shouldRouteToChatTui(["--tui", "--json"], { stdout }, false)).toBe(true);
    expect(shouldRouteToChatTui([], {}, true)).toBe(true);
    expect(shouldRouteToChatTui(["--classic"], {}, true)).toBe(false);
    expect(shouldRouteToChatTui(["--json"], {}, true)).toBe(false);
    expect(shouldRouteToChatTui([], { stdout }, true)).toBe(false);
  });
});

describe("unknown chat launch flags fail closed (QA #6 class, mcp-command's pattern)", () => {
  it("names the typo'd flag and suggests the nearest real one", () => {
    expect(unknownChatTuiFlags(["--moodel", "gpt-5"])).toEqual(["--moodel"]);
    const copy = formatUnknownChatTuiFlagError(["--moodel"]);
    expect(copy).toContain("unknown flag --moodel");
    expect(copy).toContain("did you mean --model?");
    expect(copy).toContain("Supported flags:");
  });

  it("accepts every real launch flag, including --flag=value and value-taking forms", () => {
    expect(unknownChatTuiFlags([
      "--backend", "openai", "--model=gpt-5", "--session", "s1", "--workspace", "/tmp/x",
      "--tui", "--fullscreen", "--demo", "--json", "--classic", "--no-tui",
      "--continue", "--no-learning", "--learning", "off", "--rsi",
      "--dangerously-allow-all-tools", "--yolo", "--full-access", "--plain", "--preaction-deny",
      "--max-turns", "4", "--token-budget", "1000", "--cost-budget-usd", "2", "--max-retries", "3",
      "--onboarding", "--getstarted", "--no-onboarding", "--local", "--in-process",
      "--trust-directory", "trusted", "--forge-tools", "--no-forge-tools", "--forge-governed",
      "--no-forge-governed", "--forged-tool-store", "/tmp/fts",
      "--workspace-server", "https://w.example", "--workspace-agent", "a1", "--workspace-mode", "society",
      "--society-auto", "--no-society-auto", "--no-society-roster-seed", "--no-sleep-inhibitor",
      "--browser-approve", "--allow-metered-failover", "--memory-store", "/tmp/m", "--session-store", "/tmp/s",
      "--project", "p1", "--workspace-id", "w1", "--help",
    ])).toEqual([]);
  });

  it("accepts the society flags chat reads, and the --spend-* flags the spend guard refuses after it", () => {
    // The TUI simulation harness passes --brain-dir (bench/harnesses/tui-real-simulation/pty-harness/run-probe.mjs).
    // The --spend-* flags pass this check so chat/spend-cap-guard.ts can refuse them with its own message.
    expect(unknownChatTuiFlags([
      "--solo", "--brain-dir", "/tmp/brain", "--lean", "--organs", "flagship", "--spend-warn",
      "--spend-max-usd", "5", "--spend-default-ceiling", "10", "--spend-max-tokens", "100000",
    ])).toEqual([]);
  });

  it("does not accept the flags only omega code-worker reads (chat-command/launch-flag-truth.test.ts runs them)", () => {
    const codeWorkerOnly = [
      "--model-retries", "--tool-timeout-ms", "--max-stdout-chars", "--max-stderr-chars",
      "--context-compact-fraction", "--context-compaction-input-chars", "--context-compaction-keep-recent",
      "--context-engage-min-tokens", "--context-max-fresh-starts", "--context-stall-turns",
      "--context-stuck-repeats", "--context-window-max",
      "--alpha-parity", "--minimal", "--deep-ports", "--context-compaction", "--no-model-retry", "--no-command-approval",
      // Chat accepted these and read none of them (code-worker-chat-runtime.ts and code-worker-command.ts do).
      "--executed-verify", "--inherit-env", "--save-interactive-session",
    ];
    expect(unknownChatTuiFlags(codeWorkerOnly)).toEqual(codeWorkerOnly);
    expect(unknownChatTuiFlags(["--tui-sim-tool-fixture", "/tmp/f.json"])).toEqual(["--tui-sim-tool-fixture"]);
    expect(unknownChatTuiFlags(["--tui-sim-tool-fixture", "/tmp/f.json"], { OMEGA_TUI_SIM: "1" })).toEqual([]);
  });

  it("a value flag followed by another flag does NOT swallow that flag's validation", () => {
    expect(unknownChatTuiFlags(["--model", "--bogus"])).toEqual(["--bogus"]);
  });

  it.each(CHAT_TUI_BOOL_FLAGS)("refuses %s with a value, joined or as the next word", (flag) => {
    for (const args of [[`${flag}=true`], [`${flag}=false`], [`${flag}=`], [flag, "true"], [flag, "FALSE", "say hi"]]) {
      const unknown = unknownChatTuiFlags(args);
      expect(unknown, args.join(" ")).toHaveLength(1);
      expect(formatUnknownChatTuiFlagError(unknown)).toContain(`${flag} does not take a value.`);
    }
    expect(unknownChatTuiFlags([flag])).toEqual([]);
    expect(unknownChatTuiFlags([flag, "true story, please check it"])).toEqual([]);
    expect(unknownChatTuiFlags([flag, "--", "true"])).toEqual([]);
  });

  it("says what to type instead of a value on an on/off flag, without repeating the value", () => {
    const joined = formatUnknownChatTuiFlagError(["--preaction-deny=secret-value"]);
    expect(joined).toContain("--preaction-deny=<value>");
    expect(joined).toContain("Give --preaction-deny on its own, or leave it out.");
    expect(joined).not.toContain("secret-value");
    const spaced = formatUnknownChatTuiFlagError(["--preaction-deny false"]);
    expect(spaced).toContain("--preaction-deny <value>");
    expect(spaced).toContain("A prompt that starts with true or false goes after --.");
  });

  it.each([
    [["-m", "gpt-5", "say hi"], ["-m"], "did you mean --model?"],
    [["-m=gpt-5"], ["-m"], "did you mean --model?"],
    [["-b", "openai"], ["-b"], "did you mean --backend?"],
    [["-model", "gpt-5"], ["-model"], "did you mean --model?"],
    [["-p=say hi"], ["-<text>"], "goes after --"],
    [["-p=hi"], ["-p"], "did you mean -p \"<prompt>\"?"],
    [["-x"], ["-x"], "goes after --"],
    [["- first item"], ["-<text>"], "goes after --"],
  ])("refuses the one-dash argument in %j", (args, unknown, advice) => {
    expect(unknownChatTuiFlags(args)).toEqual(unknown);
    const copy = formatUnknownChatTuiFlagError(unknown);
    expect(copy).toContain(advice);
    expect(copy).not.toContain("first item");
  });

  it("keeps -p, -h, a lone dash, a flag's dashed value and everything after --", () => {
    for (const args of [["-p", "say hi"], ["-h"], ["-"], ["--max-output-tokens", "-5"], ["--", "-m", "- first item"]]) {
      expect(unknownChatTuiFlags(args), args.join(" ")).toEqual([]);
    }
  });

  it("starts no model turn for -m, and runs a dashed prompt given after --", async () => {
    const prompts: string[] = [];
    const provider = { id: "echo", supports: ["text"] as const, async generate(request: ModelRequest) { prompts.push(JSON.stringify(request.messages.at(-1)?.content)); return { content: "ok", toolCalls: [] }; } };
    const home = await mkdtemp(path.join(os.tmpdir(), "omega-short-flag-"));
    try {
      const run = async (args: string[]) => {
        let out = "";
        const code = await chatCommand(["--workspace", home, ...args], { provider, env: { HOME: home, OMEGA_HOME: path.join(home, ".omega"), OMEGA_TELEMETRY: "0" }, stdout: { write(chunk) { out += chunk; return true; } } });
        return { code, out };
      };
      const refused = await run(["-m", "gpt-5", "say hi"]);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain("unknown flag -m.");
      expect(prompts).toEqual([]);
      expect((await run(["--", "- first item"])).code).toBe(0);
      expect(prompts.some((prompt) => prompt.includes("- first item"))).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("starts no model turn for an on/off flag with a value", async () => {
    let calls = 0;
    const provider = { id: "echo", supports: ["text"] as const, async generate() { calls += 1; return { content: "ok", toolCalls: [] }; } };
    for (const args of [["--preaction-deny=true", "say hi"], ["--preaction-deny", "false", "say hi"]]) {
      let out = "";
      const code = await chatCommand(args, { provider, env: { OMEGA_TELEMETRY: "0" }, stdout: { write(chunk) { out += chunk; return true; } } });
      expect(code).toBe(1);
      expect(out).toContain("--preaction-deny does not take a value");
    }
    expect(calls).toBe(0);
  });

  it("excludes rejected --spend-* flags from Supported flags while retaining --cost-budget-usd", () => {
    const text = formatUnknownChatTuiFlagError(["--unknown-budget"]);
    expect(text).toContain("--cost-budget-usd");
    expect(text).not.toContain("--spend-");
  });

  it("maybeRunChatTui refuses to launch and exits 1 on an unknown flag", async () => {
    let out = "";
    const io = { stdout: { write: (value: string) => { out += value; return true; } } };
    // shouldRouteToChatTui requires an interactive stdin for the default route; force it with --tui.
    const code = await maybeRunChatTui(["--tui", "--moodel", "gpt-5"], io);
    expect(code).toBe(1);
    expect(out).toContain("unknown flag --moodel");
    expect(out).toContain("did you mean --model?");
  });

  it("does not suggest an unrelated --rsi flag for --lsp", () => {
    const copy = formatUnknownChatTuiFlagError(["--lsp"]);
    expect(copy).toContain("unknown flag --lsp");
    expect(copy).not.toContain("did you mean --rsi?");
  });
});
