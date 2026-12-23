import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTrustCeremony } from "../directory-trust.js";
import { ChatApp } from "./App.js";
import { memoryComposerDraftStore } from "./composer-draft-store.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import type { ChatTuiController, TuiStatus } from "./types.js";

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
}));

const { render, cleanup } = createTrackedInkRenderer();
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
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resume(saved: string, props: Partial<Parameters<typeof ChatApp>[0]> = {}) {
  const sent: string[] = [];
  const base = createMockTuiController({
    schedule: (fn) => {
      fn();
    },
  });
  const controller: ChatTuiController = Object.assign(Object.create(base) as ChatTuiController, {
    currentSessionId: () => "resumed",
    submit: (text: string) => {
      sent.push(`message ${text}`);
    },
    runShell: (command: string) => {
      sent.push(`shell ${command}`);
    },
  });
  const store = memoryComposerDraftStore(new Map([["resumed", { text: saved, pastes: [] }]]));
  const view = render(
    <ChatApp
      controller={controller}
      initialStatus={STATUS}
      columns={110}
      composerDraftStore={store}
      {...props}
    />,
  );
  return { ...view, sent, store };
}

describe("a saved draft that comes back, and text typed before it was on screen", () => {
  it.each([
    ["a message", "old plan alpha", "message old plan alpha\nnew words"],
    ["a shell line", "!touch made", "shell touch made\nnew words"],
  ])(
    "%s is not sent by an early Enter, and the early line stands below it",
    async (_name, saved, whole) => {
      const { stdin, sent, store, lastFrame } = resume(saved);
      stdin.write("new words\r");
      await vi.waitFor(() =>
        expect(lastFrame() ?? "").toMatch(new RegExp(`${saved}[^]*\\n[^]*new words`, "u")),
      );
      stdin.write("\r");
      await pause(100);
      expect(sent).toEqual([]);
      expect(store.load("resumed")?.text).toBe(`${saved}\nnew words`);
      await pause(900);
      stdin.write("\r");
      await vi.waitFor(() => expect(sent).toEqual([whole]));
    },
  );

  it("early text in several reads stays one line", async () => {
    const { stdin, sent, store } = resume("old plan alpha");
    stdin.write("new ");
    stdin.write("wrods\x7f\x7f\x7fords");
    stdin.write(" here");
    await vi.waitFor(() =>
      expect(store.load("resumed")?.text).toMatch(/^old plan alpha\nnew .*here$/u),
    );
    expect(sent).toEqual([]);
  });

  it("two early lines with Enter stay two lines", async () => {
    const { stdin, sent, store } = resume("old plan alpha");
    stdin.write("new words\r");
    await pause(100);
    stdin.write("more words\r");
    await vi.waitFor(() =>
      expect(store.load("resumed")?.text).toBe("old plan alpha\nnew words\nmore words"),
    );
    expect(sent).toEqual([]);
  });

  it("text typed at the trust card goes below it too", async () => {
    const { stdin, sent, store, lastFrame } = resume("!touch made", {
      trustCeremony: buildTrustCeremony({
        workspaceRoot: "/tmp/some-folder",
        homeDir: "/home/dev",
      }),
    });
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/trust/iu));
    stdin.write("new words");
    await vi.waitFor(() => expect(store.load("resumed")?.text).toBe("!touch made\nnew words"));
    expect(sent).toEqual([]);
  });

  it("text from the start screen is not lost and not sent with it", async () => {
    const { store, lastFrame } = resume("old plan alpha", { initialDraft: "typed at the start" });
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("typed at the start"));
    expect(lastFrame() ?? "").toContain("old plan alpha");
    expect(store.load("resumed")?.text).toBe("old plan alpha");
  });

  it("once it has been on screen, Enter sends it as before", async () => {
    const { stdin, sent, lastFrame } = resume("old plan alpha");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("old plan alpha"));
    await pause(900);
    stdin.write(" and more\r"); // in one read: the two texts together were not on screen before this Enter
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("old plan alpha and more"));
    await pause(100);
    expect(sent).toEqual([]);
    stdin.write("\r");
    await vi.waitFor(() => expect(sent).toEqual(["message old plan alpha and more"]));
  });
});
