/** Automatic failover passes over a custom provider with no default model and answers on the next one that has one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetModelRegistryCache } from "../../connect/model-registry-overlay.js";
import { detectAllProviderOptions } from "../custom-providers.js";
import { pickFailoverProvider } from "../durable-turn.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

let root: string;
let env: NodeJS.ProcessEnv;
let controller: ChatTuiController | undefined;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-failover-no-default-"));
  const home = path.join(root, "home");
  mkdirSync(home);
  mkdirSync(path.join(root, "ws"));
  const auth = { env: "SHARED_FIXTURE_KEY" };
  writeFileSync(
    path.join(home, "models.json"),
    JSON.stringify({
      providers: {
        acme: { baseUrl: "https://acme.test/v1", auth },
        speech: { baseUrl: "https://speech.test/v1", auth },
        zeta2: { baseUrl: "https://zeta2.test/v1", auth },
      },
      models: [
        { id: "zeta-chat", provider: "acme" },
        { id: "tts-1", provider: "speech" },
        { id: "good-chat", provider: "zeta2" },
      ],
    }),
  );
  env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    OMEGA_HOME: home,
    OMEGA_TELEMETRY: "0",
    SHARED_FIXTURE_KEY: "fixture-value",
  };
  vi.stubEnv("OMEGA_HOME", home);
  resetModelRegistryCache();
});

afterEach(async () => {
  if (controller?.shutdown !== undefined) await controller.shutdown();
  controller = undefined;
  vi.unstubAllEnvs();
  resetModelRegistryCache();
  rmSync(root, { recursive: true, force: true });
});

it("picks the provider after the one with no default model, or none when there is no other", () => {
  const options = detectAllProviderOptions(env);
  const speech = options.find((option) => option.vendor === "speech");
  expect(speech).toMatchObject({ configured: true, via: "env", defaultModel: "" });
  const order = options.filter((option) => option.configured).map((option) => option.vendor);
  expect(order).toEqual(["acme", "speech", "zeta2"]);
  const pick = (tried: string[]) =>
    pickFailoverProvider({ options, currentVendor: "acme", tried: new Set(tried) })?.vendor;
  expect(pick([])).toBe("zeta2");
  expect(pick(["zeta2"])).toBeUndefined();
});

it("answers the turn on the next provider when the first alternate has no default model", async () => {
  const asked: string[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
    if (model !== undefined) asked.push(model);
    if (model !== "good-chat")
      return Response.json({ error: { message: "service unavailable" } }, { status: 503 });
    const chunk = {
      choices: [{ index: 0, delta: { content: "answered by zeta2" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
  const messages: TuiMessage[] = [];
  const deltas: string[] = [];
  const status: Partial<TuiStatus>[] = [];
  const handlers: TuiEventHandlers = {
    onMessage: (message) => messages.push(message),
    onStreamDelta: (delta) => deltas.push(delta),
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (next) => status.push(next),
    onApproval: () => {},
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
  };
  const workspaceRoot = path.join(root, "ws");
  controller = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: workspaceRoot, fetch: fetchImpl, env },
    args: ["--backend", "acme", "--no-society-auto", "--lean"],
    workspaceRoot,
  });
  await controller.start(handlers);
  controller.setWorkflowMode?.("direct");
  controller.submit("say hello");
  await vi.waitFor(() => expect(status.some((s) => s.settledTurn === true)).toBe(true), {
    timeout: 40_000,
  });
  const shown = messages.map((message) => message.text).join("\n");
  expect(shown).toContain("switched to zeta2");
  expect(shown).not.toContain("did not start");
  expect(shown).not.toContain("Message failed");
  expect(deltas.join("")).toContain("answered by zeta2");
  expect(asked[0]).toBe("zeta-chat");
  expect(asked).toContain("good-chat");
  expect(asked).not.toContain("tts-1");
}, 60_000);
