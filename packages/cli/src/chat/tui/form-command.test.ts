import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asksForSecret,
  createEarlyText,
  createFormInputHold,
  ERASED,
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
  type Step = "form" | "closed" | readonly ["box" | "card", string];
  /** What the box gets: `seen` as it was typed, `text` as text. */
  const after = (command: string, ...steps: Step[]) => {
    const hold = createFormInputHold();
    expect(hold.active()).toBe(false);
    hold.start("opens", command);
    expect(hold.active()).toBe(true);
    const seen: string[] = [];
    for (const step of steps) {
      if (step === "form" || step === "closed") hold.drawn(step === "form");
      else hold.add(step[0] === "box" ? () => seen.push(step[1]) : undefined, step[1]);
    }
    const { again, text, dropped } = hold.end();
    for (const run of again) run();
    expect([hold.active(), hold.wasOpen()]).toEqual([false, false]);
    expect(hold.end()).toMatchObject({ again: [], text: "", dropped: false });
    return { seen, text, dropped };
  };
  const keys = (at: "box" | "card", text: string): Step[] =>
    Array.from(text, (key) => [at, key] as const);

  it("gives everything back as it was typed when no form came", () => {
    expect(after("/cd ..", ["box", "a"], ["box", ""], ["box", "\n"])).toEqual({
      seen: ["a", "", "\n"],
      text: "",
      dropped: false,
    });
  });

  it.each(["/cd ..", "/login"])("%s: one text from before a card and from the card", (command) => {
    for (const end of [[], ["closed" as const]])
      expect(
        after(
          command,
          ...keys("box", "do\n"),
          "form",
          ...keys("card", " nor"),
          ["card", ERASED],
          ["card", "t"],
          ...end,
        ),
      ).toEqual({ seen: [], text: "do\n not", dropped: false });
  });

  it("only text goes to the box when a card came: no arrow, and no Enter in front", () => {
    expect(after("/theme", ["box", "\n"], ["box", ""], "form")).toEqual({
      seen: [],
      text: "",
      dropped: false,
    });
    expect(after("/theme", ["box", "\n"], ["box", "a"], "form").text).toBe("a");
  });

  it("gives back what came after a card closed as it was typed, when nothing came before", () => {
    expect(after("/trust", "form", "closed", ["box", "/theme"], ["box", "\n"])).toEqual({
      seen: ["/theme", "\n"],
      text: "",
      dropped: false,
    });
  });

  it("a paste that came with a command that asks for a secret is for no box once its card is there", () => {
    expect(after("/login", ["box", "1"], ["box", "demo-key"], "form")).toEqual({
      seen: [],
      text: "",
      dropped: true,
    });
    expect(after("/login", "form", ["card", "demo-key"], "closed").dropped).toBe(true);
    expect(after("/theme", ["box", "a paste"], "form")).toMatchObject({
      text: "a paste",
      dropped: false,
    });
    expect(after("/login", ["box", "no card"]).seen).toEqual(["no card"]);
  });

  it.each([
    ["/login", true, true],
    ["/tools", true, true],
    ["/mcp key DEMO", true, false],
    ["/cd ..", false, false],
  ])(
    "%s: the text waits for a second Enter %s, and so does what is typed next %s",
    (command, textWaits, secondEnter) => {
      const hold = createFormInputHold();
      hold.start("opens", command);
      expect(hold.end()).toMatchObject({ textWaits, secondEnter });
    },
  );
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

  it.each([
    [true, [true, true, false]],
    [false, [false, false, false]],
  ])("text from before a card waits for a second Enter: %s", (second, want) => {
    const text = createEarlyText(() => undefined);
    text.keptBefore(second);
    text.edited("a message", "a");
    const held = [text.holds("a message"), text.holds("a message")];
    vi.runAllTimers();
    expect([...held, text.holds("a message")]).toEqual(want);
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
