import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORM_TEXT_DROPPED } from "./form-command.js";
import {
  cleanup,
  KEY,
  MARKS_PASTES,
  newTerminal,
  open,
  pause,
  removeFolders,
} from "./form-command-view.test-helper.js";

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

describe("a key that comes right after a command", () => {
  describe("a key that is typed early", () => {
    const key = KEY;
    it.each([
      ["/setup", 0, false],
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
      [20, 100].map((gap) => [command, gap] as const),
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
});
