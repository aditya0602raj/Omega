/**
 * The claude-code backend chats but runs no tools. The welcome box used to promise "plans · runs tools · remembers"
 * and offer "explain this repo" and "@api.ts add a retry wrapper" there, so a new user on their Claude subscription
 * only learned it could not touch files after asking. Now the box says chat only when the session starts there, and a
 * switch afterwards (setup connecting the subscription, `/model`) adds one note, since the box is drawn once.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { BRANDING_TAGLINE, BRANDING_TAGLINE_CHAT_ONLY } from "./components/Branding.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";
import { CLAUDE_CODE_CHAT_ONLY_NOTE, isClaudeCodeRoute } from "../claude-code-tool-markup.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(() => cleanup());

const STATUS: TuiStatus = {
  model: "claude-opus-5-5",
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
const flat = (frame: string | undefined): string =>
  (frame ?? "")
    .replace(/[│╭╮╰╯─]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** The mock controller, with a hook to push a status from "the live controller" after start. */
function controllerWithStatusPush(): {
  controller: ChatTuiController;
  push: (status: Partial<TuiStatus>) => void;
} {
  const base = createMockTuiController({ schedule: () => {} });
  let handlers: TuiEventHandlers | undefined;
  return {
    controller: {
      ...base,
      start(h) {
        handlers = h;
        void base.start(h);
      },
    },
    push: (status) => handlers?.onStatus(status),
  };
}

describe("claude-code is chat only: the TUI says so", () => {
  it("names the claude-code route (bare or with a model) and nothing else", () => {
    expect(isClaudeCodeRoute("claude-code")).toBe(true);
    expect(isClaudeCodeRoute("claude-code:sonnet")).toBe(true);
    expect(isClaudeCodeRoute("claude-sonnet-4-5")).toBe(false);
    expect(isClaudeCodeRoute("anthropic")).toBe(false);
    expect(isClaudeCodeRoute(undefined)).toBe(false);
  });

  it("a session that starts on claude-code: the welcome box says chat only, offers no tool examples, and adds no note", async () => {
    const { controller } = controllerWithStatusPush();
    const { lastFrame } = render(
      <ChatApp
        controller={controller}
        initialStatus={{ ...STATUS, providerId: "claude-code:opus-5-5" }}
        columns={110}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    await sleep(50);
    const frame = flat(lastFrame());
    expect(frame).toContain(BRANDING_TAGLINE_CHAT_ONLY);
    expect(frame).not.toContain(BRANDING_TAGLINE);
    expect(frame).not.toContain("explain this repo");
    expect(frame).not.toContain(CLAUDE_CODE_CHAT_ONLY_NOTE);
  });

  it("a switch to claude-code after the box was drawn adds the note once, even when the route is reported again", async () => {
    const { controller, push } = controllerWithStatusPush();
    const { lastFrame } = render(
      <ChatApp controller={controller} initialStatus={STATUS} columns={140} />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    expect(flat(lastFrame())).toContain(BRANDING_TAGLINE);
    push({ providerId: "claude-code:opus-5-5" });
    await vi.waitFor(() => expect(flat(lastFrame())).toContain(CLAUDE_CODE_CHAT_ONLY_NOTE));
    push({ providerId: "anthropic" });
    await sleep(30);
    push({ providerId: "claude-code:sonnet" });
    await sleep(50);
    expect(count(flat(lastFrame()), CLAUDE_CODE_CHAT_ONLY_NOTE)).toBe(1);
  });

  it("a session on another backend keeps the full welcome and gets no note (control)", async () => {
    const { controller } = controllerWithStatusPush();
    const { lastFrame } = render(
      <ChatApp
        controller={controller}
        initialStatus={{ ...STATUS, providerId: "claude-opus-5-5" }}
        columns={110}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
    await sleep(50);
    const frame = flat(lastFrame());
    expect(frame).toContain(BRANDING_TAGLINE);
    expect(frame).toContain("explain this repo");
    expect(frame).not.toContain(CLAUDE_CODE_CHAT_ONLY_NOTE);
  });
});
