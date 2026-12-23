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
  it("keeps the input in order when no form came", () => {
    const hold = createFormInputHold();
    expect(hold.active()).toBe(false);
    hold.start("may-open", false);
    const seen: string[] = [];
    hold.add(() => seen.push("a"), "a");
    hold.add(() => seen.push("Enter"), "");
    expect([hold.active(), hold.opening()]).toEqual([true, "may-open"]);
    const { kept, dropped } = hold.end();
    for (const run of kept) run();
    expect([seen, dropped, hold.active()]).toEqual([["a", "Enter"], false, false]);
  });
});

describe("a form that opened", () => {
  it.each([
    ["is open", true, "", "after", [], true],
    ["is open", true, "", "", [], false],
    ["has closed", false, "", "after", ["after"], false],
    ["has closed", false, "before", "after", ["after"], true],
    ["has closed", false, "before", "", [""], true],
  ])(
    "it %s (%s), %j came before it and %j behind it: %j is for the box",
    (_name, isOpen, before, after, want, lost) => {
      const hold = createFormInputHold();
      const seen: string[] = [];
      hold.start("opens", false);
      hold.add(() => seen.push(before), before);
      hold.drawn(true);
      hold.add(() => seen.push(after), after);
      hold.drawn(isOpen);
      expect(hold.wasOpen()).toBe(true);
      const { kept, dropped } = hold.end();
      for (const run of kept) run();
      expect([seen, dropped, hold.wasOpen()]).toEqual([want, lost, false]);
    },
  );

  it("says that text was lost which is not for the box", () => {
    const hold = createFormInputHold();
    hold.start("opens", false);
    hold.drawn(true);
    hold.add(undefined, "typed at the card");
    hold.drawn(false);
    expect(hold.end()).toEqual({ kept: [], dropped: true, secondEnter: false });
    expect(hold.end().dropped).toBe(false);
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
    text.edited("a message", "a");
    expect(text.holds("a message")).toBe(false);
  });

  it("holds every Enter of the first moment, says so once, and lets the next one go", () => {
    const kept = vi.fn();
    const text = createEarlyText(kept);
    text.start(true, []);
    text.edited("a message", "a");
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
    text.start(true, []);
    text.edited("a", "");
    vi.advanceTimersByTime(1_000);
    text.edited("a message", "a");
    expect([text.holds("a message"), text.holds("a message")]).toEqual([true, true]);
    vi.runAllTimers(); // the read has ended
    expect(text.holds("a message")).toBe(false);
  });

  it("does not hold a draft that was there before and was not changed", () => {
    const text = createEarlyText(() => undefined);
    text.edited("an older draft", "an older draf");
    text.start(true, []);
    expect(text.holds("an older draft")).toBe(false);
  });

  it("does not hold text that was begun later, or after the box was emptied", () => {
    const text = createEarlyText(() => undefined);
    text.start(true, []);
    text.edited("a", "");
    text.edited("", "a");
    vi.advanceTimersByTime(1_000);
    text.edited("a message", "");
    expect(text.holds("a message")).toBe(false);
  });

  it("forgets the text when something else emptied the box", () => {
    const text = createEarlyText(() => undefined);
    text.start(true, []);
    text.edited("early", "");
    vi.advanceTimersByTime(1_000);
    text.edited("a message", "");
    expect(text.holds("a message")).toBe(false);
  });

  it.each([
    [false, [true, false]],
    [true, [true, true, true, false]],
  ])(
    "waits for a second Enter: %s. What came with the command is kept from its own Enter",
    (second, want) => {
      const text = createEarlyText(() => undefined);
      const held: boolean[] = [];
      text.start(second, [() => text.edited("first", ""), () => held.push(text.holds("first"))]);
      held.push(text.holds("first"));
      if (second) {
        text.edited("first and more", "first");
        vi.advanceTimersByTime(1_000);
        held.push(text.holds("first and more"));
        vi.runAllTimers();
        held.push(text.holds("first and more"));
      }
      expect(held).toEqual(want);
    },
  );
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
