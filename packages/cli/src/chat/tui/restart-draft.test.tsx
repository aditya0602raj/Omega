/** The draft a `/restart` hands over is in the input box of the new chat, whichever way that chat starts. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_RESTART_ENV, restartValue, writeRestartNote } from "../restart-note.js";

const painted: ReactElement[] = [];
vi.mock("ink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ink")>()),
  render: vi.fn((element: ReactElement) => {
    painted.push(element);
    return { waitUntilExit: async () => undefined, unmount: () => undefined };
  }),
}));
vi.mock("../../chat-command/update-notice.js", () => ({
  maybeShowChatUpdateNotice: async () => undefined,
  openChatUpdateWatch: async () => undefined,
  takeLaunchLine: () => undefined,
}));
const { createTrackedInkRenderer } = await import("./ink-test-renderer.test-helper.js");
const { prepareChatTuiLaunch } = await import("./entry.js");
const { tryRunFastChatTui } = await import("./fast-boot.js");

const { render, cleanup } = createTrackedInkRenderer();
const roots: string[] = [];
const exitCode = process.exitCode;
afterEach(() => {
  cleanup();
  painted.length = 0;
  process.exitCode = exitCode;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function restartedInto(): { workspace: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-restart-draft-"));
  roots.push(root);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    OMEGA_HOME: path.join(root, ".omega"),
    OMEGA_NO_UPDATE_CHECK: "1",
  };
  delete env["OMEGA_MANAGED_SETTINGS_PATH"];
  delete env["OMEGA_MANAGED_POLICY_CACHE_PATH"];
  const name = writeRestartNote(env, {
    sessionId: "s",
    fromVersion: "1.0.0",
    draft: "my half message",
  });
  env[CHAT_RESTART_ENV] = restartValue(name, undefined);
  return { workspace: root, env };
}

describe("the draft after /restart", () => {
  it("is in the first frame of a chat that starts the short way", async () => {
    const { workspace, env } = restartedInto();
    expect(
      await tryRunFastChatTui(["--workspace", workspace], {
        env,
        stdinIsTty: true,
        markOwnsProcess: () => {},
      }),
    ).toBe(true);
    const { lastFrame } = render(painted[0]!);
    expect(lastFrame() ?? "").toContain("my half message");
  });

  it("is given to the App of a chat that starts the long way", async () => {
    const { workspace, env } = restartedInto();
    const prepared = await prepareChatTuiLaunch(["--demo", "--workspace", workspace], {
      env,
      workspace,
    });
    prepared.disposeRejectionHandler();
    expect(prepared.appProps.initialDraft).toBe("my half message");
    await prepared.appProps.controller.shutdown?.();
  }, 30_000);
});
