import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTuiController, TuiStatus } from "./types.js";

vi.hoisted(() => {
  for (const name of ["TMUX", "STY", "ZELLIJ"]) delete process.env[name];
  process.env["TERM"] = "xterm-256color";
});

import { ChatApp } from "./App.js";
import { memoryComposerDraftStore } from "./composer-draft-store.js";
import {
  asksForSecret,
  EARLY_TEXT_KEPT,
  FORM_TEXT_DROPPED,
  FORM_TEXT_KEPT,
} from "./form-command.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import { pasteMarkers } from "./paste-markers.js";
import { allSlashCommandEntries } from "./slash.js";

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
}));

const { render, cleanup } = createTrackedInkRenderer();
const newTerminal = (): void => {
  pasteMarkers.forget();
  pasteMarkers.request(); // the test output is no terminal, so the App does not ask
  pasteMarkers.read("\x1b[>0;276;0c"); // the terminal's name
};
beforeEach(newTerminal);
afterEach(() => cleanup());

const STATUS = {
  model: "claude-opus-4-8",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  busy: false,
  statusLabel: "ready",
} as TuiStatus;
const MARKS_PASTES = "\x1b[?2004;1$y";
const TYPED = "typed-too-early-5d1f";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const folders: string[] = [];
afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));
function untrustedFolder() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "omega-form-command-"));
  folders.push(workspaceRoot);
  writeFileSync(join(workspaceRoot, "AGENTS.md"), "Answer briefly.\n");
  return { workspaceRoot, env: { OMEGA_HOME: join(workspaceRoot, "omega-home") } };
}

/** `trust`: a folder nobody was asked about yet, so `/trust` has its card. */
async function open({
  trust = false,
  card,
}: { readonly trust?: boolean; readonly card?: "setup" | "login" } = {}) {
  await allSlashCommandEntries();
  const messages: string[] = [];
  const saved: string[] = [];
  const base = createMockTuiController({
    schedule: (fn) => {
      fn();
    },
  });
  const controller: ChatTuiController = Object.assign(Object.create(base) as ChatTuiController, {
    submit: (text: string) => {
      messages.push(text);
    },
    dispatchSlash: () => undefined,
    listSessions: async () => {
      await pause(20);
      return [];
    },
  });
  const store = memoryComposerDraftStore();
  const composerDraftStore = {
    ...store,
    save: (...args: Parameters<typeof store.save>) => {
      saved.push(args[1].text);
      store.save(...args);
    },
  };
  const view = render(
    <ChatApp
      controller={controller}
      initialStatus={STATUS}
      columns={110}
      composerDraftStore={composerDraftStore}
      {...(trust ? untrustedFolder() : {})}
      {...(card !== undefined ? { onboarding: true, autoOpenLoginMenu: card === "login" } : {})}
    />,
  );
  if (card === undefined)
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("type a task"));
  else await pause(900);
  return { ...view, messages, saved };
}

const OPENING = [
  "/login",
  "/login openai",
  "/login --api-key",
  "/login openai --api-key",
  "/auth",
  "/model",
  "/provider add",
  "/provider add openai",
  "/provider rotate",
  "/secret DEMO_TOKEN",
  "/mcp key DEMO_TOKEN",
  "/mcp add demo npx demo",
  "/mcp tools demo",
  "/sessions",
  "/continue",
  "/manage",
  "/theme",
  "/skin",
  "/indicator",
  "/ps",
  "/credits",
  "/subscribe",
  "/migrate",
  "/tools",
  "/trust",
  "/onboard",
  "/setup",
  "/cd ..",
  "/connect github",
];
/** Those of them that open no form in this chat: there is nothing to add, to show or to ask. */
const OPENS_NOTHING = [
  "/mcp add demo npx demo",
  "/mcp tools demo",
  "/credits",
  "/tools",
  "/trust",
  "/setup",
  "/cd ..",
  "/connect github",
];
/** It looks for other tools first, so its card can come before or after the text is taken. */
const OPENS_LATER = "/migrate";
const WITH_FORM = OPENING.filter(
  (command) => command !== OPENS_LATER && !OPENS_NOTHING.includes(command),
);
/** What comes in one piece with one of these can be the secret, so it is for no box once the form is there. */
const SECRET_FORM = WITH_FORM.filter(asksForSecret);
const CARD = WITH_FORM.filter((command) => !asksForSecret(command));
const WAYS: readonly (readonly [string, (command: string) => readonly string[]])[] = [
  ["in one read", (command) => [`${command}\r1\r${TYPED}\r`]],
  ["with no Enter at its end", (command) => [`${command}\r1\r${TYPED}`]],
  ["as a marked paste", (command) => [`${command}\r1\r\x1b[200~${TYPED}\x1b[201~\r`]],
  ["right behind the command", (command) => [`${command}\r${TYPED}\r`]],
  [
    "as a marked paste right behind the command",
    (command) => [`${command}\r\x1b[200~${TYPED}\x1b[201~\r`],
  ],
];

describe.each(CARD)("%s opens a card: text that comes together with it", (command) => {
  it.each(WAYS)("%s: is in the box, and not sent", async (_name, reads) => {
    const { stdin, messages, saved, frames } = await open();
    stdin.write(MARKS_PASTES);
    for (const read of reads(command)) stdin.write(read);
    await vi.waitFor(() =>
      expect(frames.join("\n").replace(/\s+/gu, " ")).toContain(FORM_TEXT_KEPT),
    );
    await pause(100);
    expect(saved.at(-1)).toMatch(new RegExp(`^(1\n)?${TYPED}\n?$`, "u"));
    expect(messages).toEqual([]);
  });
});

describe.each(SECRET_FORM)("%s and text that comes together with it", (command) => {
  it.each(WAYS)(
    "a terminal that marks pastes, %s: not sent, not shown, not saved",
    async (_name, reads) => {
      const { stdin, messages, saved, frames } = await open();
      stdin.write(MARKS_PASTES);
      for (const read of reads(command)) stdin.write(read);
      await pause(180);
      expect(messages).toEqual([]);
      expect(frames.join("\n")).not.toContain(TYPED);
      expect(saved.join("\n")).not.toContain(TYPED);
      await vi.waitFor(() =>
        expect(frames.join("\n").replace(/\s+/gu, " ")).toContain("Text that followed a command"),
      );
    },
  );

  it.each(WAYS)("any other terminal, %s: not sent, not shown, not saved", async (_name, reads) => {
    const { stdin, messages, saved, frames } = await open();
    for (const read of reads(command)) stdin.write(read);
    await pause(180);
    expect(messages).toEqual([]);
    expect(frames.join("\n")).not.toContain(TYPED);
    expect(saved.join("\n")).not.toContain(TYPED);
    await vi.waitFor(() =>
      expect(frames.join("\n").replace(/\s+/gu, " ")).toContain("Text that followed a command"),
    );
  });
});

describe.each(OPENS_NOTHING)("%s opens no form: text that comes together with it", (command) => {
  it.each(WAYS)(
    "%s: is in the box, and no Enter that came with it sends it",
    async (_name, reads) => {
      const { stdin, messages, frames, lastFrame } = await open();
      stdin.write(MARKS_PASTES);
      for (const read of reads(command)) stdin.write(read);
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain(TYPED));
      await pause(250);
      expect(messages).toEqual([]);
      expect(frames.join("\n")).not.toContain(FORM_TEXT_DROPPED.slice(0, 40));
    },
  );
});

describe.each(["/setup", "/tools", "/cd ..", "/connect github"])(
  "%s: someone types on at once",
  (command) => {
    it.each([60, 150])("one key every %d ms from the start: nothing is lost", async (gap) => {
      const { stdin, messages, lastFrame } = await open();
      stdin.write(MARKS_PASTES);
      stdin.write(`${command}\r`);
      for (const key of "what time is it") {
        await pause(gap);
        stdin.write(key);
      }
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain("what time is it"));
      await pause(700);
      stdin.write("\r");
      await pause(100);
      if (messages.length === 0) stdin.write("\r");
      await vi.waitFor(() => expect(messages).toEqual(["what time is it"]));
    });
  },
);

describe("text that comes together with a command", () => {
  // The first load takes long in a test, and the terminal's answer about pastes counts for a short time.
  beforeAll(async () => {
    await import("../../migrate/index.js");
    await import("./components/MigrateWizardOverlay.js");
  });

  it.each(WAYS)(`${OPENS_LATER}, %s: not sent`, async (_name, reads) => {
    const { stdin, messages, frames } = await open();
    stdin.write(MARKS_PASTES);
    for (const read of reads(OPENS_LATER)) stdin.write(read);
    await vi.waitFor(() => expect(frames.at(-1)).toContain("Migration Wizard"));
    await pause(900);
    expect(messages).toEqual([]);
  });

  it.each(WITH_FORM)(
    "%s: a form that is already open does not hand the rest of the text to the message box",
    async (command) => {
      // The other lists show it in their own search field.
      const shows = ["/sessions", "/continue", "/model"].includes(command);
      const { stdin, messages, saved, frames } = await open();
      stdin.write(MARKS_PASTES);
      for (const read of [`${command}\r`, TYPED.slice(0, 5), TYPED.slice(5, 9), TYPED.slice(9)]) {
        stdin.write(read);
        await pause(20);
      }
      await pause(300);
      expect(messages).toEqual([]);
      expect(saved.join("\n")).not.toContain(TYPED.slice(9));
      if (!shows) expect(frames.join("\n")).not.toContain(TYPED.slice(9));
    },
  );

  it.each([
    ["known", MARKS_PASTES],
    ["other", ""],
  ])(
    "%s terminal: a list that opens after a while sends none of the reads that follow at once",
    async (_name, answer) => {
      const { stdin, messages, frames } = await open();
      if (answer.length > 0) stdin.write(answer);
      for (const read of ["/sessions\r", "1\r", TYPED.slice(0, 9), `${TYPED.slice(9)}\r`]) {
        stdin.write(read);
        await pause(4);
      }
      await pause(180);
      expect(messages).toEqual([]);
      if (answer.length > 0) expect(frames.at(-1)).toContain("resume a session");
    },
  );

  it("what comes after the form has closed is in the box, and not sent", async () => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    for (const read of ["/theme\r", "\r", TYPED.slice(0, 9), TYPED.slice(9), "\r"]) {
      stdin.write(read);
      await pause(25);
    }
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain(TYPED.slice(9)));
    await pause(250);
    expect(messages).toEqual([]);
    stdin.write("\x15");
    await pause(150);
    stdin.write("a message\r");
    await vi.waitFor(() => expect(messages).toEqual(["a message"]));
  });

  it.each([
    ["/trust", 1],
    ["/login", 2],
  ])(
    "%s: what is typed before its card and at it is one message, %d Enter sends it",
    async (command, enters) => {
      for (const gap of [60, 150]) {
        newTerminal();
        const { stdin, messages, frames, unmount } = await open({ trust: command === "/trust" });
        stdin.write(MARKS_PASTES);
        stdin.write(`${command}\r`);
        for (const key of "do not, wait") {
          stdin.write(key);
          await pause(gap);
        }
        await pause(300);
        expect(frames.at(-1)).toContain("do not, wait");
        expect(messages).toEqual([]);
        stdin.write("\x1b");
        await pause(300);
        for (let i = 1; i < enters; i += 1) {
          stdin.write("\r");
          await pause(150);
          expect(messages).toEqual([]);
        }
        stdin.write("\r");
        await vi.waitFor(() => expect(messages).toEqual(["do not, wait"]));
        unmount();
      }
    },
    20_000,
  );

  const KEY = "sk-fake-745ddb889cd777e9"; // made up
  describe("a key that is typed early", () => {
    const key = KEY;
    it.each([
      ["/setup", 0, false],
      ["/setup", 250, false],
      ["/setup", 450, false],
      ["/tools", 250, false],
      ["/login", 0, true],
      ["/login", 700, true],
      ["/model anthropic", 0, false],
      ["/model", 0, true],
      ["/connect github", 0, false],
    ])(
      "%s, %d ms later: is in no box",
      async (command, gap, card) => {
        for (const reads of [
          [`${key}\r`],
          [key.slice(0, 3), key.slice(3, 9), key.slice(9), "\r"],
          [...key],
        ]) {
          newTerminal();
          const { stdin, messages, saved, frames, unmount } = await open();
          stdin.write(MARKS_PASTES);
          stdin.write(`${command}\r`);
          await pause(gap);
          for (const read of reads) {
            stdin.write(read);
            await pause(2);
          }
          // The sign-in menu takes a pasted key for its own key field, which hides it.
          if (card) await pause(900);
          else
            await vi.waitFor(() =>
              expect(frames.join("\n").replace(/\s+/gu, " ")).toContain(
                FORM_TEXT_DROPPED.slice(0, 40),
              ),
            );
          await pause(150);
          if (card) stdin.write("\x1b");
          await pause(150);
          expect(messages).toEqual([]);
          expect(frames.at(-1)).not.toContain(key.slice(-6));
          expect(saved.at(-1) ?? "").not.toContain(key.slice(-6));
          expect(saved.join("\n")).not.toContain(key);
          // The list of models has its own search field.
          if (command !== "/model") expect(frames.join("\n")).not.toContain(key);
          unmount();
        }
      },
      20_000,
    );
  });

  it.each(
    ["/model", "/model anthropic", "/provider add", "/login"].flatMap((command) =>
      [20, 40, 100, 300].map((gap) => [command, gap] as const),
    ),
  )(
    "other terminal: a key %s + %d ms is in no box, and Enter sends nothing",
    async (command, gap) => {
      for (const typed of [KEY, "correcthorsebattery"]) {
        if (typed !== KEY && gap > 40) continue; // the form is there, and takes it
        newTerminal();
        const { stdin, messages, saved, frames, unmount } = await open();
        stdin.write(`${command}\r`);
        await pause(gap);
        stdin.write(typed);
        await pause(900);
        stdin.write("\x1b");
        await pause(250);
        stdin.write("\r");
        await pause(150);
        expect(messages).toEqual([]);
        expect(saved.join("\n")).not.toContain(typed);
        expect(frames.at(-1)).not.toContain(typed);
        // The list of models has its own search field.
        if (command !== "/model") expect(frames.join("\n")).not.toContain(typed);
        unmount();
      }
    },
    20_000,
  );

  it.each(["setup", "login"] as const)(
    "a key at the first-run %s card is in no box; a sentence is",
    async (card) => {
      for (const reads of [[KEY], [KEY.slice(0, 9), KEY.slice(9)]]) {
        newTerminal();
        const { stdin, messages, saved, frames, unmount } = await open({ card });
        for (const read of reads) stdin.write(read);
        await pause(900);
        expect(messages).toEqual([]);
        expect(saved.at(-1) ?? "").toBe("");
        expect(saved.join("\n") + frames.join("\n")).not.toContain(KEY);
        unmount();
      }
      newTerminal();
      const { stdin, saved } = await open({ card });
      stdin.write("please look at the tests");
      await vi.waitFor(() => expect(saved.at(-1)).toBe("please look at the tests"));
    },
    20_000,
  );

  it.each([
    ["/setup", 0, 150, 0],
    ["/setup", 300, 90, 0],
    ["/login", 0, 150, 1],
  ])(
    "%s, then after %d ms a word and a key, one letter every %d ms: no box has the key",
    async (command, wait, gap, card) => {
      const { stdin, messages, saved, frames } = await open();
      stdin.write(MARKS_PASTES);
      stdin.write(`${command}\r`);
      await pause(wait);
      for (const letter of ["m", "y", " ", ...KEY.slice(0, 5), "x", "\x7f", ...KEY.slice(5)]) {
        stdin.write(letter);
        await pause(gap);
      }
      await vi.waitFor(() =>
        expect(frames.join("\n").replace(/\s+/gu, " ")).toContain(FORM_TEXT_DROPPED.slice(0, 40)),
      );
      if (card === 1) stdin.write("\x1b");
      await pause(300);
      expect(messages).toEqual([]);
      expect(saved.at(-1) ?? "").toBe("");
      expect(frames.at(-1)).not.toContain(KEY.slice(-2));
      expect(saved.join("\n") + frames.join("\n")).not.toContain(KEY);
    },
    15_000,
  );

  it("a key typed much later is in the box, as any text", async () => {
    const { stdin, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/setup\r");
    await pause(1_000);
    stdin.write(KEY);
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain(KEY));
  });

  it("a command written right after the form was closed runs", async () => {
    const { stdin, messages, frames, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/ps\r");
    await pause(60);
    stdin.write("\x1b");
    await pause(40);
    stdin.write("/theme\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("live preview"));
    expect(messages).toEqual([]);
    expect(frames.join("\n")).not.toContain(FORM_TEXT_DROPPED.slice(0, 40));
  });

  it("other terminal: the box gets none of it when the command waits for its own Enter", async () => {
    const { stdin, messages, saved, frames } = await open();
    for (const read of ["/theme\r", "\r", TYPED.slice(0, 9), TYPED.slice(9), "\r"]) {
      stdin.write(read);
      await pause(25);
    }
    await pause(250);
    expect(messages).toEqual([]);
    expect(frames.join("\n") + saved.join("\n")).not.toContain(TYPED.slice(9));
    stdin.write("\r");
    await vi.waitFor(() => expect(frames.at(-1)).toContain("live preview"));
    await pause(150);
    stdin.write("\u001b");
    await pause(250);
    stdin.write("a message");
    await pause(150);
    stdin.write("\r");
    await vi.waitFor(() => expect(messages).toEqual(["a message"]));
  });

  it("other terminal: what is typed after the waiting command is not a part of it", async () => {
    const { stdin, messages, frames } = await open();
    stdin.write(`/login\r${TYPED}\r`);
    await pause(150);
    expect(frames.at(-1)).toContain("Enter runs the first line.");
    await pause(1_100);
    for (const key of "more") {
      stdin.write(key);
      await pause(5);
    }
    stdin.write("\r");
    await vi.waitFor(() => expect(frames.at(-1)).toContain("Sign in"));
    await pause(150);
    expect(messages).toEqual([]);
    expect(frames.join("\n").replace(/\s+/gu, " ")).not.toMatch(/\/login ?more/u);
  });

  it("a message before the command is sent", async () => {
    const { stdin, messages, frames } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write(`a message\r/theme\r${TYPED}\r`);
    await pause(250);
    expect(messages).toEqual(["a message"]);
    expect(frames.at(-1)).toContain(TYPED);
  });

  it("goes to the model when the command opened nothing", async () => {
    const { stdin, messages, frames } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/provider list\rfirst\rsecox\x7fnd\r");
    await vi.waitFor(() => expect(messages).toEqual(["first", "second"]));
    expect(frames.join("\n")).not.toContain(FORM_TEXT_DROPPED.slice(0, 40));
  });

  it("after a command that only answered, one more Enter sends it", async () => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/cd ..\rfirst\r");
    await vi.waitFor(() =>
      expect((lastFrame() ?? "").replace(/\s+/gu, " ")).toContain(EARLY_TEXT_KEPT),
    );
    expect(messages).toEqual([]);
    stdin.write("\r");
    await vi.waitFor(() => expect(messages).toEqual(["first"]));
    stdin.write("second\r");
    await vi.waitFor(() => expect(messages).toEqual(["first", "second"]));
  });

  it("does not send what comes in after a slow drawing", async () => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/setup\r1");
    await pause(20);
    await new Promise<void>((resolve) => {
      setImmediate(() => {
        for (const until = Date.now() + 300; Date.now() < until;); // every timer of the chat is due when this ends
        // The chat reads the terminal two turns of the event loop after it hears about input.
        setImmediate(() =>
          setImmediate(() => {
            stdin.write(`\r${TYPED}\r`);
            resolve();
          }),
        );
      });
    });
    await pause(900);
    expect(messages).toEqual([]);
    expect(lastFrame()).toContain(TYPED);
  });

  it.each([
    ["Esc Esc", ["\x1b", "\x1b"]],
    ["Ctrl-C", ["\x03"]],
    ["Ctrl-U", ["\x15"]],
  ])("%s empties the box: the next message needs one Enter", async (_name, keys) => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write("/setup\r");
    await pause(250);
    stdin.write(TYPED);
    await pause(900);
    for (const key of keys) {
      stdin.write(key);
      await pause(200);
    }
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain(TYPED));
    stdin.write("a message");
    await pause(150);
    stdin.write("\r");
    await vi.waitFor(() => expect(messages).toEqual(["a message"]));
  });

  it("another command that comes together with the first one runs", async () => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/setup\r/theme\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("live preview"));
    expect(messages).toEqual([]);
  });

  it.each(["/setup", "/tools"])(
    "%s: what is typed right after its answer waits for its own Enter",
    async (command) => {
      const { stdin, messages, lastFrame } = await open();
      stdin.write(MARKS_PASTES);
      stdin.write(`${command}\r`);
      await pause(250);
      stdin.write("first\rsecond\r");
      await vi.waitFor(() =>
        expect((lastFrame() ?? "").replace(/\s+/gu, " ")).toContain(EARLY_TEXT_KEPT),
      );
      await pause(900);
      expect(messages).toEqual([]);
      expect(lastFrame()).toContain("second");
      stdin.write("\r");
      await vi.waitFor(() => expect(messages).toEqual(["first\nsecond"]));
    },
  );

  it("an Enter that comes later does not send text that was typed right after the command", async () => {
    const { stdin, messages } = await open();
    stdin.write("/setup\r");
    await pause(250);
    stdin.write(TYPED);
    await pause(900);
    stdin.write("\r");
    await pause(100);
    expect(messages).toEqual([]);
    stdin.write("\r");
    await vi.waitFor(() => expect(messages).toEqual([TYPED]));
  });

  it.each(["a message", "/cd ..", "/theme dark"])(
    "%s: a message right after it is sent at once",
    async (line) => {
      const { stdin, messages } = await open();
      stdin.write(MARKS_PASTES);
      stdin.write(`${line}\r`);
      await pause(250);
      stdin.write("next\r");
      await vi.waitFor(() => expect(messages.at(-1)).toBe("next"));
    },
  );

  it("another command right after the first one runs", async () => {
    const { stdin, lastFrame } = await open();
    stdin.write("/setup\r");
    await pause(250);
    stdin.write("/theme\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/theme/iu));
    expect(lastFrame() ?? "").not.toContain("Not sent");
  });

  it("what is typed after the person closed the form is in the box, also when the chat was busy till then", async () => {
    const { stdin, messages, lastFrame } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/ps\r");
    for (let i = 0; i < 16; i += 1) {
      await pause(50);
      stdin.write("\x1b[B"); // keys all the time, so the chat never saw a pause
    }
    stdin.write("\x1b");
    await pause(50);
    stdin.write("a message\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("a message"));
    expect(messages).toEqual([]);
    stdin.write("\r");
    await vi.waitFor(() => expect(messages).toEqual(["a message"]));
  });

  it("a message typed after the form was closed is sent at once", async () => {
    const { stdin, messages } = await open();
    stdin.write(MARKS_PASTES);
    stdin.write("/ps\r");
    await pause(300);
    stdin.write("\x1b");
    await pause(150);
    stdin.write("a message\r");
    await vi.waitFor(() => expect(messages).toEqual(["a message"]));
  });

  it("any other terminal: a pasted text that names such a command inside a sentence stays whole", async () => {
    const { stdin, lastFrame } = await open();
    stdin.write("run /login first\rthen go on\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("then go on"));
  });
});
