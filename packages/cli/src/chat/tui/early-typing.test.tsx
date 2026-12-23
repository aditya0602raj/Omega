import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { earlyTypingProps } from "./early-typing.js";
import { prepareChatTuiLaunch } from "./entry.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import { DA1_QUERY } from "./terminal-background.js";
import type { TuiStatus } from "./types.js";

const { render, cleanup } = createTrackedInkRenderer();
const undo: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const step of undo.splice(0).reverse()) step();
});

/** The props the real launch hands the chat when `typed` was in the terminal before the chat opened. */
async function launchWith(typed: string, trust: readonly string[]) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-early-typing-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "project");
  mkdirSync(workspace);
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode: () => stdin,
    pause: () => stdin,
  });
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: 100,
    rows: 30,
    write: (data: string) => {
      if (data.includes(DA1_QUERY)) {
        // As a terminal does it: the held keys come first, then its replies, then keys typed after the query.
        queueMicrotask(() => {
          stdin.emit("data", Buffer.from(typed.slice(0, 4), "utf8"));
          stdin.emit(
            "data",
            Buffer.from("\x1b]11;rgb:1010/1010/1010\x07" + typed.slice(4) + "\x1b[?62;4c", "utf8"),
          );
        });
      }
      return true;
    },
  });
  for (const [name, value] of [
    ["stdin", stdin],
    ["stdout", stdout],
  ] as const) {
    const original = Object.getOwnPropertyDescriptor(process, name)!;
    Object.defineProperty(process, name, { configurable: true, value });
    undo.push(() => Object.defineProperty(process, name, original));
  }
  const env = {
    HOME: root,
    OMEGA_HOME: path.join(root, "home"),
    TERM: "xterm-256color",
    OPENAI_API_KEY: "fake-key",
    OMEGA_TELEMETRY: "0",
    PATH: process.env.PATH ?? "",
  };
  const launch = await prepareChatTuiLaunch(
    ["--backend", "openai", "--model", "gpt-5.6-terra", ...trust],
    { env, workspace },
  );
  undo.push(() => {
    launch.disposeRejectionHandler();
  });
  return launch.appProps;
}

describe("text typed while Omega starts", () => {
  const TRUSTED = ["--trust-directory", "trusted"];

  it("is in the message box when the chat opens, without the terminal's own replies", async () => {
    const props = await launchWith("fix the tests", TRUSTED);
    expect(props.initialDraft).toBe("fix the tests");
    expect(props.initialSubmits).toBeUndefined();
  });

  it("is sent when Enter ended it, as in the open chat", async () => {
    const props = await launchWith("fix the tests\rand th", TRUSTED);
    expect(props.initialSubmits).toEqual([{ text: "fix the tests" }]);
    expect(props.initialDraft).toBe("and th");
  });

  it("only waits in the message box when the chat opens on the trust card", async () => {
    const props = await launchWith("fix the tests\r", []);
    expect(props.trustCeremony).toBeDefined();
    expect(props.initialSubmits).toBeUndefined();
    expect(props.initialDraft).toBe("fix the tests");
  });

  it("keeps the unsent part in the message box after the sent part has gone out", async () => {
    const controller = createMockTuiController({
      schedule: (run) => {
        run();
      },
    });
    const sent: string[] = [];
    controller.submit = (text) => {
      sent.push(text);
    };
    const status: TuiStatus = {
      model: "fixture",
      branch: "main",
      sandbox: true,
      turn: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costPriced: false,
      bgTasks: 0,
      busy: false,
      statusLabel: "ready",
    };
    const view = render(
      <ChatApp
        controller={controller}
        initialStatus={status}
        columns={100}
        rows={40}
        {...earlyTypingProps("first\rthen thi", false)}
      />,
    );
    await vi.waitFor(() => expect(sent).toEqual(["first"]));
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("› then thi"));
  });
});

describe("earlyTypingProps", () => {
  const sends = (...lines: string[]) => ({ initialSubmits: lines.map((text) => ({ text })) });

  it.each([
    ["nothing typed", "", {}],
    ["blank lines", " \r\r", {}],
    ["one line and Enter, from a terminal in line mode", "hello\n", sends("hello")],
    [
      "commands, each with Enter, then a message",
      "/permissions\r/hooks\rhello\r",
      sends("/permissions", "/hooks", "hello"),
    ],
    [
      "several lines of prose stay one text",
      "a list:\n- one\n- two\n",
      { initialDraft: "a list:\n- one\n- two" },
    ],
    [
      "a command, a message, then an unfinished line",
      "/hooks\r\n- one\r\n- two",
      { ...sends("/hooks", "- one"), initialDraft: "- two" },
    ],
    [
      "a path is not a command",
      "/usr/bin/env: not found\nwhy?\n",
      { initialDraft: "/usr/bin/env: not found\nwhy?" },
    ],
    ["Backspace, Ctrl-U and Ctrl-C", "no\x03x\x15helq\x7flo", { initialDraft: "hello" }],
    [
      "arrow keys, function keys and a lone Esc",
      "\x1b[Ahe\x1b[1;5Cl\x1bOPlo\x1b",
      { initialDraft: "hello" },
    ],
    [
      "a reply that was cut off by the end of the wait",
      "hello\x1b]11;rgb:10",
      { initialDraft: "hello" },
    ],
  ])("%s", (_name, typed, props) => {
    expect(earlyTypingProps(typed, false)).toEqual(props);
  });

  it("reads UTF-8, and drops a character that had not arrived whole", () => {
    const bytes = Buffer.from("añade 日本", "utf8").toString("latin1");
    expect(earlyTypingProps(bytes, false)).toEqual({ initialDraft: "añade 日本" });
    expect(earlyTypingProps(bytes.slice(0, -1), false)).toEqual({ initialDraft: "añade 日" });
  });

  it("sends nothing when a card opens first", () => {
    expect(earlyTypingProps("/hooks\rhello\r", true)).toEqual({ initialDraft: "/hooks\nhello" });
  });
});
