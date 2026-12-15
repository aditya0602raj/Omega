import type { Message } from "@omega/core";
import { describe, expect, it } from "vitest";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import { createBtwSlashCommand, createStashSlashCommand } from "./btw-surface.js";
import { createCopySlashCommand, extractFencedCodeBlocks } from "./copy-surface.js";
import {
  createPromptWorkflowSlashCommands,
  type PromptWorkflowSlashContext,
} from "./prompt-workflow-surface.js";
import { resolveTuiSlash } from "./tui/slash.js";
import {
  accessProfileReceipt,
  HARDWARE_CURSOR_SHOW_SEQ,
  hardwareCursorEscape,
  LINEAR_MODE_HINT,
} from "./tui/access-profile.js";

function capture() {
  const chunks: string[] = [];
  const copied: string[] = [];
  return {
    io: {
      stdout: {
        write: (v: string) => {
          chunks.push(v);
          return true;
        },
      },
      copyText: async (text: string) => {
        copied.push(text);
      },
      isTty: true,
    },
    text: () => chunks.join(""),
    copied,
  };
}

describe("Chat UX parity (/btw, /branch, /copy code, /access cursor & linear, /stash)", () => {
  it("/btw answers an isolated side question with conversation context and never modifies main history", async () => {
    const history: Message[] = [
      { role: "user", content: "We are deploying version 4.2." },
      { role: "assistant", content: "Got it, targeting v4.2." },
    ];
    const seenSnapshots: number[] = [];
    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createBtwSlashCommand({
        io: out.io,
        json: false,
        getHistory: () => history,
        askSideQuestion: async (q, snap) => {
          seenSnapshots.push(snap.length);
          return `Context has ${snap.length} turns; answer to "${q}" is v4.2.`;
        },
      }),
    );

    await reg.dispatch("/btw what version are we deploying?", undefined);
    expect(seenSnapshots).toEqual([2]);
    expect(history).toHaveLength(2); // Main history MUST remain untouched!
    expect(out.text()).toContain("not saved to history");
    expect(out.text()).toContain("v4.2");
  });

  it("/branch prints a pointer to /fork for conversation branching", async () => {
    const out = capture();
    const ctx: PromptWorkflowSlashContext = { pendingTurnInput: undefined };
    const reg = new ChatSlashRegistry<PromptWorkflowSlashContext>();
    const cmds = createPromptWorkflowSlashCommands<PromptWorkflowSlashContext>({
      io: out.io,
      json: false,
    });
    for (const c of cmds) reg.register(c);

    await reg.dispatch("/branch", ctx);
    expect(out.text()).toContain("/fork");

    const outJson = capture();
    const regJson = new ChatSlashRegistry<PromptWorkflowSlashContext>();
    for (const c of createPromptWorkflowSlashCommands<PromptWorkflowSlashContext>({
      io: outJson.io,
      json: true,
    })) {
      regJson.register(c);
    }
    await regJson.dispatch("/branch --chat --json", ctx);
    expect(JSON.parse(outJson.text().trim())).toMatchObject({
      branch: { pointer: "/fork" },
    });
  });

  it("/copy code [n] extracts and copies a single code block with OSC 52 fallback", async () => {
    const reply =
      "Here are two snippets:\n```ts\nconst a = 1;\n```\nAnd shell:\n```bash\necho hello\n```\n";
    expect(extractFencedCodeBlocks(reply)).toHaveLength(2);

    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createCopySlashCommand({
        io: out.io,
        json: false,
        getText: () => reply,
      }),
    );

    await reg.dispatch("/copy blocks", undefined);
    expect(out.text()).toContain("#1  [ts]");
    expect(out.text()).toContain("#2  [bash]");

    await reg.dispatch("/copy code 2", undefined);
    expect(out.copied).toEqual(["echo hello"]);
    expect(out.text()).toContain("code block #2 (bash)");
    // OSC 52 escape sequence was also written on TTY
    expect(out.text()).toContain("\x1b]52;c;");
  });

  it("/access offers linear mode and a hardware-cursor toggle for screen magnifiers", () => {
    expect(resolveTuiSlash("/access linear")).toEqual({ kind: "accessLinear" });
    expect(resolveTuiSlash("/access cursor on")).toEqual({ kind: "accessCursor", on: true });
    expect(resolveTuiSlash("/access cursor off")).toEqual({ kind: "accessCursor", on: false });
    expect(hardwareCursorEscape(true)).toBe(HARDWARE_CURSOR_SHOW_SEQ);
    expect(accessProfileReceipt(true, "")).toContain("--no-tui");
    expect(accessProfileReceipt(true, "")).toContain("hardware cursor on");
    expect(LINEAR_MODE_HINT).toContain("--plain");
  });

  it("/stash saves, lists, pops, and clears unfinished prompt drafts", async () => {
    const out = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(createStashSlashCommand({ io: out.io, json: false }));
    await reg.dispatch("/stash save refactor auth middleware", undefined);
    await reg.dispatch("/stash list", undefined);
    expect(out.text()).toContain("refactor auth middleware");
    await reg.dispatch("/stash pop", undefined);
    expect(out.text()).toContain("Restored stash-1");
  });
});
