import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setManagedSettingsSystemPathForTests } from "../managed-settings.js";
import { KEY_WITHOUT_FIELD, LOGIN_TEXT_DROPPED } from "./form-command.js";
import {
  cleanup,
  KEY,
  MARKS_PASTES,
  newTerminal,
  open,
  pause,
  removeFolders,
} from "./form-command-view.test-helper.js";
import type { ChatTuiController } from "./types.js";

vi.hoisted(() => {
  for (const name of ["TMUX", "STY", "ZELLIJ"]) delete process.env[name];
  process.env["TERM"] = "xterm-256color";
});

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
}));

beforeEach(newTerminal);
afterEach(() => cleanup());
afterAll(removeFolders);

type View = Awaited<ReturnType<typeof open>>;
const flat = (text: string | undefined): string => (text ?? "").replace(/[\s│]+/gu, " ");
const says = (view: View, text: string): Promise<void> =>
  vi.waitFor(() => expect(flat(view.lastFrame())).toContain(text), 3_000);
const type = async (view: View, text: string, gap: number): Promise<void> => {
  for (const letter of text) {
    view.stdin.write(letter);
    await pause(gap);
  }
};
/** No four letters of the key on any screen or in any draft. */
const expectNowhere = (view: View, key = KEY): void => {
  const seen = [...view.frames, ...view.saved].join("\n");
  for (let at = 0; at + 4 <= key.length; at += 1) expect(seen).not.toContain(key.slice(at, at + 4));
  expect(view.messages).toEqual([]);
};
const keySaver = () => {
  const keys: string[] = [];
  const controller: Partial<ChatTuiController> = {
    loginApiKey: async (vendor, key) => {
      keys.push(`${vendor} ${key}`);
      return { ok: false, reason: "a test" };
    },
  };
  return { keys, controller };
};

const TERMINALS = [
  ["a terminal that marks pastes", MARKS_PASTES],
  ["any other terminal", ""],
] as const;

describe.each(TERMINALS)("%s: a key typed by hand right after a command", (_name, answer) => {
  it.each(["/login", "/login openai", "/connect openai"])(
    "%s: it is not shown, and is in the key field once that is chosen",
    async (command) => {
      const { keys, controller } = keySaver();
      const view = await open({ controller });
      if (answer !== "") view.stdin.write(answer);
      view.stdin.write(`${command}\r`);
      await pause(50);
      await type(view, KEY, 110);
      await says(view, "what you typed is not shown");
      for (const press of ["\x1b[B", "\x1b[A", "\r"]) {
        view.stdin.write(press);
        await pause(80);
      }
      await says(view, "•".repeat(KEY.length));
      view.stdin.write("\r");
      await vi.waitFor(() => expect(keys).toEqual([expect.stringMatching(` ${KEY}$`)]));
      expectNowhere(view);
    },
    15_000,
  );

  it.each([0, 4, 30, 50])(
    "/model with a provider that has no key, %d ms later: the field takes all of it",
    async (wait) => {
      const { keys, controller } = keySaver();
      const view = await open({ controller });
      if (answer !== "") view.stdin.write(answer);
      view.stdin.write("/model groq\r");
      if (wait > 0) await pause(wait);
      await type(view, KEY, wait === 50 ? 110 : 5);
      await says(view, "•".repeat(KEY.length));
      view.stdin.write("\r");
      await vi.waitFor(() => expect(keys).toEqual([`groq ${KEY}`]));
      expectNowhere(view);
    },
    15_000,
  );

  it.each(["/setup", "/connect github"])(
    "%s, which opened no form: it is in no box, and the chat says so",
    async (command) => {
      const view = await open();
      if (answer !== "") view.stdin.write(answer);
      view.stdin.write(`${command}\r`);
      await pause(50);
      await type(view, KEY, 110);
      await says(view, "Text that followed a command");
      await pause(700);
      expect(view.saved.at(-1) ?? "").toBe("");
      expectNowhere(view);
    },
    15_000,
  );
});

it("a key typed by hand that begins as an ordinary word is in no box either", async () => {
  const key = ["a7k2m9", "x4p8q1", "z6w3r5", "t0y7"].join("");
  const view = await open();
  view.stdin.write("/setup\r");
  await pause(50);
  await type(view, key, 160);
  await says(view, "Text that followed a command");
  await pause(700);
  expect(view.saved.at(-1) ?? "").toBe("");
  expectNowhere(view, key);
}, 15_000);

it("a pause in the middle of a key typed by hand: the rest of it is in no box", async () => {
  const view = await open();
  view.stdin.write("/setup\r");
  await pause(50);
  await type(view, KEY.slice(0, 20), 60);
  await pause(1_300);
  await type(view, KEY.slice(20), 60);
  await pause(1_000);
  expect(view.saved.at(-1) ?? "").toBe("");
  expectNowhere(view);
}, 15_000);

describe("text at the menu of /login", () => {
  it.each(["/login", "/setup"])(
    "%s: it is thrown away with the menu, and what comes after that is a message",
    async (command) => {
      const view = await open(
        command === "/setup" ? { chatStatus: { keylessFallback: true } } : {},
      );
      view.stdin.write(MARKS_PASTES);
      view.stdin.write(`${command}\r`);
      await says(view, "log in / add a provider");
      await type(view, "do not wait", 30);
      view.stdin.write(`\x1b[200~${KEY}\x1b[201~`);
      await pause(150);
      view.stdin.write("\x1b");
      await says(view, LOGIN_TEXT_DROPPED);
      expect(view.saved.join("")).not.toContain("do");
      expectNowhere(view);
      await type(view, "go on now", 30);
      await pause(200);
      view.stdin.write("\r");
      await vi.waitFor(() => expect(view.messages).toEqual(["go on now"]));
    },
  );

  it("a refused sign-in keeps it for no later field", async () => {
    const folder = mkdtempSync(join(tmpdir(), "omega-key-form-"));
    const policy = join(folder, "managed-settings.json");
    writeFileSync(policy, JSON.stringify({ auth: { forceLoginMethod: "oauth-browser" } }));
    const openMenu = async (view: View): Promise<void> => {
      view.stdin.write("/login\r");
      await says(view, "log in / add a provider");
    };
    const chooseKey = async (view: View): Promise<void> => {
      for (const key of ["\x1b[B", "\x1b[A", "\r"]) {
        view.stdin.write(key);
        await pause(80);
      }
    };
    try {
      setManagedSettingsSystemPathForTests(policy);
      const view = await open(keySaver());
      view.stdin.write(MARKS_PASTES);
      await openMenu(view);
      await type(view, "typed-here", 20);
      await chooseKey(view);
      await says(view, "managed");
      setManagedSettingsSystemPathForTests(undefined);
      await openMenu(view);
      await chooseKey(view);
      await says(view, "key: (paste your key)");
      expect(view.lastFrame()).not.toContain("\u2022");
    } finally {
      setManagedSettingsSystemPathForTests(undefined);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("text of more than one word does not go into the key field", async () => {
    const view = await open(keySaver());
    view.stdin.write(MARKS_PASTES);
    view.stdin.write("/login\r");
    await says(view, "log in / add a provider");
    await type(view, "two words", 20);
    for (const press of ["\x1b[B", "\x1b[A", "\r"]) {
      view.stdin.write(press);
      await pause(80);
    }
    await says(view, LOGIN_TEXT_DROPPED);
    expect(view.lastFrame()).not.toContain("•");
  });
});

describe("a command that opened no field, and a paste after it", () => {
  const after = async (command: string): Promise<View> => {
    const view = await open();
    view.stdin.write(MARKS_PASTES);
    view.stdin.write(`${command}\r`);
    await pause(1_000);
    return view;
  };
  const paste = (view: View, text: string): void => view.stdin.write(`\x1b[200~${text}\x1b[201~`);

  it.each(["/setup", "/connect github"])(
    "%s: a key is not kept once, and the chat says where its field is",
    async (command) => {
      const view = await after(command);
      paste(view, KEY);
      view.stdin.write("\r");
      await says(view, KEY_WITHOUT_FIELD);
      expectNowhere(view);
      paste(view, KEY);
      await says(view, KEY);
    },
  );

  it.each([
    "correcthorsebatterystaple",
    "0f8fad5bd9cb469fa16570867728950e12345678",
    "https://example.com/a?id=0f8fad5bd9cb469fa165",
    "packages/cli/src/chat/tui/form-command.ts",
    "shot-a1b2c3d4e5f6g7h8i9.png",
    "yes",
  ])("%s is text as always", async (text) => {
    const view = await after("/setup");
    paste(view, text);
    await vi.waitFor(() => expect(view.saved.at(-1)).toBe(text));
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.messages).toEqual([text]));
  });

  it("only the next input counts", async () => {
    const view = await after("/setup");
    view.stdin.write("a");
    await pause(50);
    view.stdin.write("\x7f");
    await pause(50);
    paste(view, KEY);
    await says(view, KEY);
  });
});

describe("a command that takes a while", () => {
  const slow = async () => {
    let end = (): void => undefined;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const view = await open({ controller: { dispatchSlash: () => ended } });
    view.stdin.write(MARKS_PASTES);
    view.stdin.write("/setup wizard\r");
    await pause(300);
    return { view, end };
  };

  it("what is typed till it has ended is not shown, and a message is in the box then", async () => {
    const { view, end } = await slow();
    await type(view, "please go on", 20);
    await pause(400);
    expect(view.saved.join("")).not.toContain("please");
    end();
    await vi.waitFor(() => expect(view.saved.at(-1)).toBe("please go on"));
    expect(view.messages).toEqual([]);
  });

  it("the first letters of a key are not in the box either", async () => {
    const { view, end } = await slow();
    await type(view, KEY.slice(0, 6), 20);
    end();
    await pause(700);
    await type(view, KEY.slice(6), 110);
    await pause(1_000);
    expect(view.saved.at(-1) ?? "").toBe("");
    expectNowhere(view);
  });
});
