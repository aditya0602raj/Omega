/**
 * A line sent while the chat is still loading, when the chat then opens on a card: the message box that painted first
 * (fast-boot.tsx) took it, and it must not go to the model because the card was answered.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sleep, startChatMachine, type ChatMachine } from "./chat-pty.test-helper.js";

let machine: ChatMachine;
beforeAll(async () => {
  machine = await startChatMachine();
});
afterAll(() => machine.close());

describe.skipIf(process.platform === "win32")("a line sent before the chat was ready", () => {
  it.each([
    { card: "the trust card", flags: ["--no-onboarding"], setup: false },
    { card: "the trust card and then setup", flags: ["--onboarding"], setup: true },
  ])(
    "waits in the message box when the chat opens on $card",
    async ({ flags, setup }) => {
      const before = machine.asked.length;
      const chat = machine.start({ flags, fast: true });
      try {
        await chat.until(() => chat.output().includes("type a task"), "the message box", 240_000);
        await chat.send("hello world");
        await chat.until(() => chat.output().includes("1. hello world"), "the line that waits");
        await chat.answerTrustCard();
        if (setup) {
          await chat.until(() => chat.output().includes("esc close"), "setup");
          await sleep(1_000);
          chat.bridge.stdin.write("\x1b");
          await sleep(2_000);
        }
        await chat.send(" again");
        await chat.until(() => machine.asked.length > before, "the message");
        expect(machine.asked.slice(before)).toHaveLength(1);
        expect(machine.asked[before]).toContain("hello world again");
      } finally {
        await chat.end();
      }
    },
    360_000,
  );
});
