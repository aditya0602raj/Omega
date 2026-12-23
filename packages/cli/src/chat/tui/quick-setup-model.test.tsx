import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { OnboardingWizard } from "./components/OnboardingWizard.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./mock-controller.js";
import { pickQuickStartModelOption } from "./onboarding-completion.js";
import { defaultTuiTheme } from "./theme.js";
import type { TuiEventHandlers, TuiModelOption, TuiStatus } from "./types.js";

const { render, cleanup } = createTrackedInkRenderer();
const roots: string[] = [];
afterEach(() => {
  cleanup();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const STATUS: TuiStatus = {
  model: "echo",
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
const custom = (vendor: string, defaultModel: string): TuiModelOption => ({
  vendor,
  label: vendor,
  defaultModel,
  configured: true,
  via: "env",
});
const noop = { onPickModel() {}, onInit() {}, onFinish() {}, onQuickStart() {}, onSkip() {} };
const flat = (frame: string | undefined) =>
  (frame ?? "").replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");

describe("quick setup and the model it uses", () => {
  for (const columns of [60, 80, 100, 120])
    it(`the card names the model at ${columns} columns`, () => {
      const options = [custom("acme", "acme-chat-large-2026-10-01")];
      const { lastFrame } = render(
        <OnboardingWizard theme={defaultTuiTheme} options={options} {...noop} columns={columns} />,
      );
      const frame = flat(lastFrame());
      expect(frame).toContain("use acme and jump straight into chat");
      expect(frame).toContain("acme-chat-large-2026-10-01");
      for (const line of (lastFrame() ?? "").split("\n"))
        expect(line.length).toBeLessThanOrEqual(columns);
    });

  it("a provider whose default is not a chat model is not offered", () => {
    const speech = custom("acme", "tts-1");
    expect(pickQuickStartModelOption([speech])).toBeUndefined();
    expect(pickQuickStartModelOption([speech, custom("other", "chat-1")])?.vendor).toBe("other");
    const { lastFrame } = render(
      <OnboardingWizard theme={defaultTuiTheme} options={[speech]} {...noop} columns={100} />,
    );
    expect(lastFrame()).not.toContain("quick setup");
  });

  it("the chat says which provider and model it now uses", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-quick-setup-"));
    roots.push(root);
    const workspaceRoot = path.join(root, "ws");
    mkdirSync(workspaceRoot);
    const controller = {
      ...createMockTuiController({ schedule: () => {} }),
      start(h: TuiEventHandlers) {
        h.onModelOptions([custom("acme", "acme-chat-1")]);
        h.onStatus({ statusLabel: "ready", busy: false });
      },
      completeOnboarding: () => ({
        ok: true as const,
        backend: "acme",
        model: "acme-chat-1",
        completedAt: "2026-06-29T00:00:00.000Z",
      }),
    };
    const { lastFrame, stdin } = render(
      <ChatApp
        controller={controller}
        initialStatus={STATUS}
        onboarding
        columns={100}
        workspaceRoot={workspaceRoot}
        env={{ HOME: path.join(root, "home"), OMEGA_HOME: path.join(root, "omega") }}
        detectReusableLogins={() => []}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("quick setup"));
    stdin.write("\r");
    await vi.waitFor(() => expect(flat(lastFrame())).toContain("chat now uses acme/acme-chat-1"));
    expect(flat(lastFrame())).toContain("/model");
  });
});
