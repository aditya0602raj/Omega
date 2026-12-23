/**
 * What scripts read from `omega chat` when stdout is not a terminal: the text 1.9.0 printed there, byte for byte. A chat at
 * a terminal may say more, or say it better.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";
import { renderFailedTurnOutput } from "./turn-output.js";
import type { ChatCommandIo } from "./types.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function streams(terminal: boolean) {
  const text = { stdout: "", stderr: "" };
  const io = {
    stdout: { isTTY: terminal, write: (chunk: string) => ((text.stdout += chunk), true) },
    stderr: { write: (chunk: string) => ((text.stderr += chunk), true) },
  };
  return { text, io };
}

/** Runs the chat on the offline echo model in a new folder that holds one text file. */
async function chat(terminal: boolean, args: readonly string[], lines?: readonly string[]) {
  const workspace = mkdtempSync(path.join(tmpdir(), "script-stdout-"));
  folders.push(workspace);
  writeFileSync(path.join(workspace, "notes.txt"), "fixture");
  const { text, io } = streams(terminal);
  const code = await chatCommand(["--backend", "echo", "--no-tui", "--no-onboarding", ...args], {
    ...io,
    isTty: terminal,
    workspace,
    env: { HOME: workspace, OMEGA_HOME: path.join(workspace, ".home"), PATH: process.env.PATH },
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    ...(lines === undefined
      ? {}
      : {
          stdin: (async function* () {
            yield* lines;
          })(),
        }),
  } as never);
  return { code, ...text };
}

describe("an answer cut on every try, with -p", () => {
  const cut = (terminal: boolean) => {
    const { text, io } = streams(terminal);
    renderFailedTurnOutput({
      io: { ...io, color: false, oneShot: true } as ChatCommandIo,
      json: false,
      turn: 1,
      line: "do the task",
      message:
        "Model provider m1 stream interrupted after 1 event(s) (168 bytes) (chat.completions).",
      answerCut: true,
      oneShot: {
        model: "m1",
        sessionId: "chat-1",
        resume: "omega chat --session chat-1 --model m1",
      },
    } as never);
    return text;
  };

  it("stdout is not a terminal: 1.9.0's text there, how to go on at stderr", () => {
    const { stdout, stderr } = cut(false);
    expect(stdout).toBe(
      [
        "",
        "  ✗ The message failed: Model provider m1 stream interrupted after 1 event(s) (168 bytes) (chat.completions).",
        "  Fix: Fix the cause above, then run this command again.",
        "  The message is saved in session chat-1. After the fix, `omega chat --session chat-1 --model m1` reopens it.",
        "",
      ].join("\n"),
    );
    expect(stderr).toContain("The connection dropped before the answer was complete.");
    expect(stderr).toContain(
      'Next: To go on from the part that arrived, run `omega chat --session chat-1 --model m1 "continue"`.',
    );
  });

  it("a terminal: the new text on screen, nothing on stderr", () => {
    const { stdout, stderr } = cut(true);
    expect(stdout).toContain("The connection dropped before the answer was complete.");
    expect(stdout).not.toContain("The message failed");
    expect(stderr).toBe("");
  });
});

describe("the welcome text in a folder of documents", () => {
  it("a piped chat and its /home print what 1.9.0 printed", async () => {
    const { stdout: out } = await chat(false, [], ["/home\n", "/exit\n"]);
    expect(out.split("What do you want to build?")).toHaveLength(3);
    expect(out.split("▸ type a task…    build · fix · explain · refactor")).toHaveLength(3);
    expect(out).not.toContain("What do you want done?");
  });

  it("a chat at a terminal names what the folder holds", async () => {
    const { stdout: out } = await chat(true, [], ["/exit\n"]);
    expect(out).toContain("What do you want done?");
    expect(out).not.toContain("What do you want to build?");
  });
});

describe("--continue with nothing saved", () => {
  const NOTICE = "no saved sessions in this project yet — starting a new session.\n";
  for (const [name, args, lines] of [
    ["-p before --continue", ["-p", "do it", "--continue"], undefined],
    ["a piped message", ["--continue"], ["do it\n"]],
  ] as const) {
    it(`${name}: the notice is the first line of stdout, and the message is answered`, async () => {
      const { code, stdout, stderr } = await chat(false, args, lines);
      expect(code).toBe(0);
      expect(stdout.startsWith(NOTICE)).toBe(true);
      expect(stdout).toContain("Echo: do it");
      expect(stderr).not.toContain("no saved sessions");
    });
  }
});
