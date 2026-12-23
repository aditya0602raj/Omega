/**
 * A custom provider whose name is also another name of a built-in backend, named by a switch inside a running chat:
 * the switch is refused before any key is asked for and before the backend changes, as a start that names it is.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModelRegistryCache } from "../connect/model-registry-overlay.js";
import { createModelSlashCommands } from "./model-surface.js";
import { ChatApp } from "./tui/App.js";
import { createTrackedInkRenderer } from "./tui/ink-test-renderer.test-helper.js";
import { createMockTuiController } from "./tui/mock-controller.js";
import type { TuiEventHandlers, TuiModelOption, TuiStatus } from "./tui/types.js";

const { render, cleanup } = createTrackedInkRenderer();
const BASE = "http://127.0.0.1:18961/v1";
let root: string;
let file: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-shadowed-switch-"));
  file = path.join(root, "models.json");
  env = { OMEGA_HOME: root, PATH: process.env.PATH ?? "" };
  resetModelRegistryCache();
});
afterEach(() => {
  cleanup();
  rmSync(root, { recursive: true, force: true });
  resetModelRegistryCache();
});

/** models.json with these keyless providers, each listing one model. */
function define(...ids: readonly string[]): void {
  writeFileSync(
    file,
    JSON.stringify({
      providers: Object.fromEntries(ids.map((id) => [id, { baseUrl: BASE, auth: "none" }])),
      models: ids.map((id) => ({ id: `${id}-chat`, provider: id })),
    }),
  );
}

const option = (vendor: string, configured: boolean): TuiModelOption => ({
  vendor,
  label: vendor,
  defaultModel: `${vendor}-default`,
  configured,
  via: configured ? "env" : "none",
});
const STATUS: TuiStatus = {
  model: "acme-chat",
  vendor: "acme",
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
const flat = (frame: string | undefined) => (frame ?? "").replace(/\s+/g, " ");

async function typeInChat(line: string, options: readonly TuiModelOption[]) {
  const workspaceRoot = path.join(root, "ws");
  mkdirSync(workspaceRoot, { recursive: true });
  const base = createMockTuiController({ schedule: () => {} });
  const switchModel = vi.fn(async (vendor: string, modelId?: string) => ({
    ok: true as const,
    vendor,
    model: modelId ?? `${vendor}-default`,
    providerId: vendor,
    liveRebound: true,
  }));
  const controller = {
    ...base,
    start(handlers: TuiEventHandlers) {
      const started = base.start(handlers);
      handlers.onModelOptions(options);
      return started;
    },
    refreshModelOptions: () => {},
    loginApiKey: vi.fn(async () => ({ ok: true, message: "saved" })),
    switchModel,
  };
  const { stdin, lastFrame } = render(
    <ChatApp
      controller={controller as never}
      columns={120}
      env={env}
      workspaceRoot={workspaceRoot}
      initialStatus={STATUS}
    />,
  );
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain("type a task"));
  stdin.write(line);
  await vi.waitFor(() => expect(lastFrame() ?? "").toContain(line));
  await new Promise((resolve) => setTimeout(resolve, 60));
  if (/· esc(?: dismiss)?\s*$/mu.test(lastFrame() ?? "")) stdin.write("\u001b");
  await vi.waitFor(() => {
    expect(lastFrame() ?? "").toMatch(/\bsend\b/i);
    expect(lastFrame() ?? "").not.toMatch(/run command|run typed/i);
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  stdin.write("\r");
  return { switchModel, lastFrame };
}

describe("the full-screen chat's /model with the name of a shadowed custom provider", () => {
  for (const [line, id, builtIn] of [
    ["/model gpt/gpt-chat", "gpt", "openai"],
    ["/model gpt:gpt-chat", "gpt", "openai"],
    ["/model gpt gpt-chat", "gpt", "openai"],
    ["/model gpt", "gpt", "openai"],
    ["/model lms/lms-chat", "lms", "lmstudio"],
    ["/model claude/claude-chat", "claude", "anthropic"],
    ["/model local/local-chat", "local", "echo"],
  ] as const)
    for (const configured of [true, false])
      it(`${line} is refused with the built-in provider ${configured ? "set up" : "not set up"}`, async () => {
        define("acme", id);
        const { switchModel, lastFrame } = await typeInChat(line, [
          option("acme", true),
          option(builtIn, configured),
        ]);
        await vi.waitFor(() =>
          expect(flat(lastFrame())).toContain(`"${id}" is a custom provider in`),
        );
        const frame = flat(lastFrame());
        expect(frame).toContain(`built-in backend "${builtIn}"`);
        expect(frame).toContain(`omega providers remove ${id}`);
        expect(frame).toContain(`type /model ${builtIn}`);
        expect(frame).not.toContain("API key");
        expect(switchModel).not.toHaveBeenCalled();
      });

  for (const [line, defined, options, expected] of [
    ["/model openai/some-model", ["acme", "gpt"], ["openai"], ["openai", "some-model"]],
    ["/model gpt/some-model", ["acme"], ["openai"], ["openai", "some-model"]],
    ["/model beta/beta-chat", ["acme", "gpt", "beta"], ["beta"], ["beta", "beta-chat"]],
  ] as const)
    it(`${line} still switches when the name is not shadowed`, async () => {
      define(...defined);
      const { switchModel } = await typeInChat(line, [
        option("acme", true),
        ...options.map((vendor) => option(vendor, true)),
      ]);
      await vi.waitFor(() => expect(switchModel).toHaveBeenCalled());
      expect(switchModel.mock.calls[0]!.slice(0, 2)).toEqual(expected);
    });

  it("a model id that a listed provider has with that name before the slash still switches", async () => {
    define("acme", "google");
    const router = { ...option("openrouter", true), defaultModel: "google/some-model" };
    const { switchModel } = await typeInChat("/model google/some-model", [router]);
    await vi.waitFor(() => expect(switchModel).toHaveBeenCalled());
    expect(switchModel.mock.calls[0]!.slice(0, 2)).toEqual(["openrouter", "google/some-model"]);
  });
});

describe("line mode's /model with the name of a shadowed custom provider", () => {
  async function run(line: string, backend: string) {
    let text = "";
    const switched: string[] = [];
    const commands = createModelSlashCommands({
      io: { env, stdout: { write: (chunk: string) => ((text += chunk), true) } },
      json: false,
      getModel: () => "m0",
      getProviderId: () => backend,
      getBackend: () => backend,
      isSwitchable: () => true,
      switchModel: async (target) => {
        switched.push(target);
        return { ok: true, model: target, providerId: target };
      },
    });
    await commands.model.run(line, undefined as never);
    return { text, switched };
  }

  for (const [line, backend] of [
    ["/model gpt/gpt-chat", "openai"],
    ["/backend gpt/gpt-chat", "openai"],
    ["/model gpt/gpt-chat --json", "acme"],
    ["/model gpt/gpt-chat", "anthropic"],
    ["/model gpt", "openai"],
  ] as const)
    it(`${line} on ${backend} is refused`, async () => {
      define("acme", "gpt");
      const { text, switched } = await run(line, backend);
      expect(switched).toEqual([]);
      expect(text).toContain("is a custom provider in");
      expect(text).toContain("the model was not switched");
    });

  for (const [line, backend] of [
    ["/model google/some-model", "openrouter"],
    ["/model google/some-model", "lmstudio"],
    ["/model openai/some-model", "openai"],
  ] as const)
    it(`${line} on ${backend} still switches`, async () => {
      define("acme", "google", "gpt");
      expect((await run(line, backend)).switched).toEqual([line.split(" ")[1]]);
    });
});
