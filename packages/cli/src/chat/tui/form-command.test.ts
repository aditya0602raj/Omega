import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asksForSecret,
  createEarlyText,
  createFormInputHold,
  waitsForSecondEnter,
  cutAfterFormCommand,
  formOpening,
} from "./form-command.js";

const CHAT = fileURLToPath(new URL("..", import.meta.url));

describe("commands that can open a form", () => {
  it.each([
    ["/login", "opens"],
    ["/login openai", "opens"],
    ["/signin", "opens"],
    ["/model", "opens"],
    ["/model opus", "may-open"],
    ["/provider add", "may-open"],
    ["/secret GITHUB_TOKEN", "opens"],
    ["/mcp key GITHUB_TOKEN", "opens"],
    ["/theme", "opens"],
    ["/theme nebula", undefined],
    ["/trust", "opens"],
    ["/trust reset", undefined],
    ["/logout", "opens"],
    ["/focus on", undefined],
    ["/setup wizard", "opens"],
    ["/cd ../other", "opens"],
    ["/connect", undefined],
    ["/connect github", "opens"],
    ["/help", undefined],
    ["/status", undefined],
    ["/compact", undefined],
    ["login", undefined],
    ["!login", undefined],
    ["", undefined],
  ])("%s: %s", (line, opening) => {
    expect(formOpening(line)).toBe(opening);
  });

  it.each([
    ["/login openai", true],
    ["/setup", true],
    ["/connect github", true],
    ["/provider add", true],
    ["/secret DEMO_TOKEN", true],
    ["/mcp key DEMO_TOKEN", true],
    ["/theme", false],
    ["/sessions", false],
    ["/cd ..", false],
    ["/help", false],
    ["my /login fails", false],
  ])("%s can ask for a secret: %s", (line, secret) => {
    expect(asksForSecret(line)).toBe(secret);
  });

  // A backend command that starts to ask belongs in askingBackendCommand.
  it("knows every place where a backend command asks for a line", () => {
    const asking = readdirSync(CHAT)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .filter((name) => /await withControlPrompt\(/u.test(readFileSync(join(CHAT, name), "utf8")));
    expect(asking).toEqual([
      "approval-gate.ts", // approval cards in the full-screen chat
      "cd-surface.ts", // /cd
      "directory-trust-line-command.ts", // line mode only; the full-screen chat has its own card
      "setup-surface.ts", // /setup
      "slash-command-composition.ts", // line mode only
    ]);
  });
});

describe("cutAfterFormCommand", () => {
  const opens = (line: string): boolean => line === "/login";
  it.each([
    ["", "/login\n1\nkey", "/login"],
    ["", "hello\n/login\n1", "hello\n/login"],
    ["/log", "in\n1", "in"],
    ["/login", "\n", ""],
    ["", "/login", undefined],
    ["", "see /login\nthen go on", undefined],
  ])("%j + %j", (before, text, part) => {
    expect(cutAfterFormCommand(before, text, opens)).toBe(part);
  });
});

describe("createFormInputHold", () => {
  it("keeps the input in order, and says whether it had text", () => {
    const hold = createFormInputHold();
    expect(hold.active()).toBe(false);
    hold.start("may-open", false);
    const seen: string[] = [];
    hold.add(() => seen.push("a"), "a");
    hold.add(() => seen.push("Enter"), "");
    expect([hold.active(), hold.opening()]).toEqual([true, "may-open"]);
    const { again, hadText } = hold.end();
    for (const run of again) run();
    expect([seen, hadText, hold.active()]).toEqual([["a", "Enter"], true, false]);
    hold.start("opens", false);
    hold.add(() => undefined, "");
    expect(hold.end().hadText).toBe(false);
  });
});

describe("a form that opened and closed", () => {
  it("keeps apart what came before it and what came after it closed", () => {
    const hold = createFormInputHold();
    hold.start("opens", true);
    hold.add(() => undefined, "before");
    hold.drawn(true);
    const seen: string[] = [];
    hold.add(() => seen.push("after"), "after");
    hold.drawn(false);
    expect(hold.wasOpen()).toBe(true);
    const held = hold.end();
    for (const run of held.again) run();
    expect([seen, held.dropped, held.hadText, hold.wasOpen()]).toEqual([
      ["after"],
      true,
      true,
      false,
    ]);
  });

  it.each([
    [100, false],
    [700, true],
  ])("a form that was there for %d ms: closed by hand is %s", (shown, byHand) => {
    vi.useFakeTimers();
    try {
      const hold = createFormInputHold();
      hold.start("opens", false);
      hold.drawn(true);
      vi.advanceTimersByTime(shown);
      hold.drawn(false);
      vi.advanceTimersByTime(1_000);
      hold.drawn(false);
      expect(hold.end().closedByHand).toBe(byHand);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createEarlyText", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds nothing before a command was drawn", () => {
    const text = createEarlyText(() => undefined);
    text.edited("a message");
    expect(text.holds("a message")).toBe(false);
  });

  it("holds every Enter of the first moment, says so once, and lets the next one go", () => {
    const kept = vi.fn();
    const text = createEarlyText(kept);
    text.start();
    text.edited("a message");
    expect([
      text.holds("a message"),
      text.holds("a message"),
      text.holds(" "),
      text.holds("/model"),
    ]).toEqual([true, true, false, false]);
    vi.advanceTimersByTime(1_000);
    expect([text.holds("a message"), kept.mock.calls.length]).toEqual([false, 1]);
  });

  it("holds the first Enter later for text that was begun in that moment", () => {
    const text = createEarlyText(() => undefined);
    text.start();
    text.edited("a");
    vi.advanceTimersByTime(1_000);
    text.edited("a message");
    expect([text.holds("a message"), text.holds("a message")]).toEqual([true, true]);
    vi.runAllTimers(); // the read has ended
    expect(text.holds("a message")).toBe(false);
  });

  it("does not hold a draft that was there before and was not changed", () => {
    const text = createEarlyText(() => undefined);
    text.edited("an older draft");
    text.start();
    expect(text.holds("an older draft")).toBe(false);
  });

  it("does not hold text that was begun later, or after the box was emptied", () => {
    const text = createEarlyText(() => undefined);
    text.start();
    text.edited("a");
    text.edited("");
    vi.advanceTimersByTime(1_000);
    text.edited("a message");
    expect(text.holds("a message")).toBe(false);
  });
});

it.each([
  ["/setup", true],
  ["/setup bootstrap", true],
  ["/tools", true],
  ["/login", true],
  ["/login openai", true],
  ["/signin", true],
  ["/cd ..", false],
  ["/model", false],
  ["/sessions", false],
  ["/connect github", false],
  ["/setupx", false],
  ["a message about /setup", false],
])("%s: text right after it waits for a second Enter: %s", (line, waits) => {
  expect(waitsForSecondEnter(line)).toBe(waits);
});
