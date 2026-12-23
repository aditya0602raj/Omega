/**
 * What a chat on a custom provider sends and charges, on both surfaces, read from a loopback endpoint: the price and
 * the output limit set for its models in `models.json`, and the launch flags that bound a session.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StructuredResponsesProvider, type ModelProvider } from "@omega/core";
import { chatCommand } from "../chat-command.js";
import { chatLaunchError } from "../chat-command/tui-routing.js";
import {
  resetModelRegistryCache,
  setModelRegistryProjectRoot,
} from "../connect/model-registry-overlay.js";
import { oneShotOutputCeiling } from "../max-output-tokens.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiMessage } from "./tui/types.js";
import { priceChatTurn } from "./turn-cost.js";
import { formatTuiTurnError } from "./tui/turn-error-copy.js";
import { knownTurnFailureHeadline } from "./turn-failure-headlines.js";
import {
  ChatHardBudgetExceededError,
  createChatHardBudgetController,
  HARD_BUDGET_STOPPED_HEADLINE,
  HARD_BUDGET_UNPRICED_HEADLINE,
} from "./hard-budget.js";

interface WireRequest {
  readonly model?: string;
  readonly max_tokens?: number;
  readonly max_completion_tokens?: number;
}

let dir: string;
let env: NodeJS.ProcessEnv;
let server: Server;
let wire: WireRequest[];
let controller: ChatTuiController | undefined;

/** Every reply reports 5,000 input and 100 output tokens. */
async function startEndpoint(): Promise<number> {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      if (request.url?.endsWith("/chat/completions") !== true) {
        response.statusCode = request.method === "GET" ? 200 : 404;
        response.end(JSON.stringify({ object: "list", data: [] }));
        return;
      }
      const sent = JSON.parse(body) as WireRequest & { readonly stream?: boolean };
      wire.push(sent);
      const usage = { prompt_tokens: 5000, completion_tokens: 100, total_tokens: 5100 };
      if (sent.stream !== true) {
        response.end(
          JSON.stringify({
            id: "1",
            object: "chat.completion",
            model: sent.model,
            choices: [
              { index: 0, message: { role: "assistant", content: "PONG" }, finish_reason: "stop" },
            ],
            usage,
          }),
        );
        return;
      }
      response.setHeader("content-type", "text/event-stream");
      const chunk = (choice: object, more: object = {}): string =>
        `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", model: sent.model, choices: [{ index: 0, finish_reason: null, ...choice }], ...more })}\n\n`;
      response.write(chunk({ delta: { role: "assistant", content: "PONG" } }));
      response.end(`${chunk({ delta: {}, finish_reason: "stop" }, { usage })}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "omega-launch-price-"));
  wire = [];
  const port = await startEndpoint();
  const home = path.join(dir, "home");
  await mkdir(home, { recursive: true });
  await mkdir(path.join(dir, "work"));
  env = {
    PATH: process.env.PATH,
    HOME: dir,
    OMEGA_HOME: home,
    FX_KEY: "test-only",
    OMEGA_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
    OMEGA_SHELL_CONFINEMENT: "off",
    OMEGA_MODEL_RETRY: "off",
  };
  vi.stubEnv("OMEGA_HOME", home);
  await writeFile(
    path.join(home, "models.json"),
    JSON.stringify({
      version: 1,
      providers: {
        fx: {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          auth: { env: "FX_KEY" },
          defaultModel: "plain-model",
        },
      },
      models: [
        { id: "priced-model", provider: "fx", pricing: { input: 1.25, output: 10 } },
        { id: "claude-sonnet-4-6", provider: "fx", pricing: { input: 0.5, output: 1 } },
        { id: "small-model", provider: "fx", maxOutputTokens: 8192 },
      ],
    }),
  );
  resetModelRegistryCache();
});

afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  vi.unstubAllEnvs();
  setModelRegistryProjectRoot(undefined);
  resetModelRegistryCache();
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

async function chat(
  args: readonly string[],
  lines?: readonly string[],
): Promise<{ readonly code: number; readonly out: string }> {
  let out = "";
  const code = await chatCommand(
    ["--backend", "fx", "--trust-directory", "trusted", "--no-learning", ...args],
    {
      env,
      workspace: path.join(dir, "work"),
      ...(lines !== undefined
        ? {
            stdin: (async function* () {
              yield* lines;
            })(),
          }
        : {}),
      stdout: {
        write: (text) => {
          out += text;
          return true;
        },
      },
    },
  );
  return { code, out };
}

async function openTui(args: readonly string[]): Promise<{
  readonly controller: ChatTuiController;
  readonly messages: TuiMessage[];
  readonly text: () => string;
}> {
  const messages: TuiMessage[] = [];
  const ignore = (): void => {};
  const handlers: TuiEventHandlers = {
    onMessage: (message) => {
      messages.push(message);
    },
    onStreamDelta: ignore,
    onStreamEnd: ignore,
    onTool: ignore,
    onThinking: ignore,
    onStatus: ignore,
    onApproval: ignore,
    onModelOptions: ignore,
    onSocietyTree: ignore,
    onExit: ignore,
  };
  const work = path.join(dir, "work");
  controller = createLiveTuiController({
    io: { env, workspace: work },
    args: [
      "--backend",
      "fx",
      "--trust-directory",
      "trusted",
      "--no-society-auto",
      "--no-learning",
      ...args,
    ],
    workspaceRoot: work,
  });
  await controller.start(handlers);
  return {
    controller,
    messages,
    text: () =>
      messages
        .filter((message) => message.role === "system")
        .map((message) => message.text)
        .join("\n"),
  };
}

// 5,000 in and 100 out at $1.25 and $10 per million: $0.00625 + $0.001.
const TURN_USD = 0.00725;

describe("a price set in models.json", () => {
  it("prices a custom provider's turns in line mode, in /cost and in the trajectory file", async () => {
    const file = path.join(dir, "trajectory.json");
    const { code, out } = await chat(
      ["--model", "priced-model", "--atif-path", file],
      ["hi", "/cost"],
    );
    expect(code).toBe(0);
    expect(wire.length).toBeGreaterThan(0);
    expect(out).toContain("$0.0073");
    expect(out).not.toContain("price unknown");
    expect(await readFile(file, "utf8")).toContain(String(TURN_USD));
  });

  it("lets --max-budget-usd start and stop on it", async () => {
    expect((await chat(["--model", "priced-model", "--max-budget-usd", "1", "hi"])).code).toBe(0);
    const { code, out } = await chat(
      ["--model", "priced-model", "--max-budget-usd", "0.001"],
      ["hi", "again"],
    );
    expect(code).toBe(3);
    expect(out).toContain("Hard spend cap reached ($0.0073 of $0.001 used");
  });

  it("comes before the vendor's list price, and only under its own provider", () => {
    const turn = {
      providerId: "claude-sonnet-4-6",
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
      model: "claude-sonnet-4-6",
    };
    vi.stubEnv("OMEGA_HOME", env.OMEGA_HOME);
    expect(priceChatTurn({ ...turn, overlayVendor: "fx" })).toEqual({ usd: 0.5 });
    expect(priceChatTurn({ ...turn, overlayVendor: "anthropic" })).toEqual({ usd: 3 });
    expect(
      priceChatTurn({
        ...turn,
        providerId: "priced-model",
        model: "priced-model",
        overlayVendor: "gateway",
      }),
    ).toMatchObject({ unpricedReason: expect.any(String) });
  });

  it("prices the full-screen terminal's turns, /cost and budgets", async () => {
    const tui = await openTui(["--model", "priced-model", "--cost-budget-usd", "0.001"]);
    tui.controller.submit("hi");
    await vi.waitFor(
      () => {
        expect(tui.text()).toContain("Token/cost budget exceeded");
      },
      { timeout: 20_000 },
    );
    tui.controller.dispatchSlash!("/cost");
    await vi.waitFor(
      () => {
        expect(tui.text()).toContain("$0.0073");
      },
      { timeout: 10_000 },
    );
  }, 60_000);

  it("lets the full-screen terminal start with --max-budget-usd", async () => {
    const tui = await openTui(["--model", "priced-model", "--max-budget-usd", "1"]);
    tui.controller.submit("hi");
    await vi.waitFor(
      () => {
        expect(tui.messages.some((message) => message.text.includes("PONG"))).toBe(true);
      },
      { timeout: 20_000 },
    );
    expect(tui.text()).not.toContain("cannot enforce a hard USD cap");
  }, 60_000);
});

const outputCaps = (): (number | undefined)[] =>
  wire.map((request) => request.max_tokens ?? request.max_completion_tokens);

describe("--max-output-tokens", () => {
  it.each([
    ["a prompt argument", ["--max-output-tokens", "200", "hi"], undefined, {}],
    ["piped lines", ["--max-output-tokens", "200"], ["hi", "again"], {}],
    ["the variable", [], ["hi"], { OMEGA_MAX_OUTPUT_TOKENS: "200" }],
  ])("bounds every call of a session started with %s", async (_what, args, lines, extraEnv) => {
    Object.assign(env, extraEnv);
    expect((await chat(["--model", "plain-model", ...args], lines)).code).toBe(0);
    expect(wire.length).toBeGreaterThan(0);
    for (const cap of outputCaps()) expect(cap).toBeLessThanOrEqual(200);
    expect(outputCaps()[0]).toBe(200);
  });

  it("bounds every call of the full-screen terminal", async () => {
    const tui = await openTui(["--model", "plain-model", "--max-output-tokens", "200"]);
    tui.controller.submit("hi");
    await vi.waitFor(
      () => {
        expect(tui.messages.some((message) => message.text.includes("PONG"))).toBe(true);
      },
      { timeout: 20_000 },
    );
    expect(wire.length).toBeGreaterThan(0);
    for (const cap of outputCaps()) expect(cap).toBeLessThanOrEqual(200);
  }, 60_000);

  it.each(["abc", "-5", "0", "1.5"])(
    "refuses %s before any call, on both surfaces",
    async (value) => {
      for (const surface of ["--classic", "--tui"]) {
        expect(chatLaunchError([surface, "--max-output-tokens", value], {})).toEqual({
          exitCode: 2,
          message: `omega chat did not start: --max-output-tokens needs a whole number of tokens from 1 up, not "${value}".\n`,
        });
      }
      const { code, out } = await chat(["--json", "--max-output-tokens", value, "hi"]);
      expect(code).toBe(2);
      expect(JSON.parse(out)).toMatchObject({
        ok: false,
        error: expect.stringContaining("whole number of tokens"),
      });
      expect(wire).toEqual([]);
    },
  );
});

describe("the output ceiling of a one-shot run with no cap chosen", () => {
  it("is the model's own limit when models.json states one", async () => {
    expect((await chat(["--model", "small-model", "hi"])).code).toBe(0);
    expect(outputCaps()[0]).toBe(8192);
    for (const cap of outputCaps()) expect(cap ?? 0).toBeLessThanOrEqual(8192);
  });

  it("is left to the server when the limit is not known, as in a session", async () => {
    expect((await chat(["--model", "plain-model", "hi"])).code).toBe(0);
    expect(outputCaps()[0]).toBeUndefined();
    wire = [];
    expect((await chat(["--model", "plain-model"], ["hi"])).code).toBe(0);
    expect(outputCaps()[0]).toBeUndefined();
  });

  it("yields to the variable and keeps the pacing default for a model that can write more", () => {
    const provider = (outputTokens?: number): ModelProvider => ({
      id: "m",
      supports: ["text"],
      generate: async () => ({ content: "" }),
      ...(outputTokens !== undefined
        ? { limits: { outputTokens: { value: outputTokens, source: "user" as const } } }
        : {}),
    });
    expect(oneShotOutputCeiling({}, provider(8192))).toEqual({ baseMaxOutputTokens: 8192 });
    expect(oneShotOutputCeiling({}, provider(128_000))).toEqual({});
    expect(oneShotOutputCeiling({}, provider())).toEqual({ disableOutputTokenCap: true });
    for (const value of ["off", "none", "0", "4096"])
      expect(oneShotOutputCeiling({ OMEGA_MAX_OUTPUT_TOKENS: value }, provider(8192))).toEqual({});
  });
});

describe("a one-shot run on a route that refuses calls with an output cap", {
  timeout: 30_000,
}, () => {
  // As a ChatGPT login does. The model's stated limit is below the pacing default of 65,536.
  async function ask(args: readonly string[], honorsMaxOutputTokens: boolean) {
    const sent: Record<string, unknown>[] = [];
    const provider = new StructuredResponsesProvider({
      id: "login-route",
      model: "login-route",
      baseUrl: "https://login-route.example/v1",
      apiKey: "test-only",
      honorsMaxOutputTokens,
      limits: { outputTokens: { value: 8192, source: "user" } },
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        const response = {
          id: "resp_1",
          model: "login-route",
          status: "completed",
          output_text: "PONG",
          output: [],
        };
        const events = [
          { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "PONG" },
          { type: "response.completed", response },
        ];
        return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    let out = "";
    const code = await chatCommand(
      ["--trust-directory", "trusted", "--no-learning", ...args, "hi"],
      {
        env,
        provider,
        workspace: path.join(dir, "work"),
        stdout: {
          write: (text) => {
            out += text;
            return true;
          },
        },
      },
    );
    return { code, out, sent };
  }

  it("answers without a cap when none was chosen", async () => {
    const { code, out, sent } = await ask([], false);
    expect(out).toContain("PONG");
    expect(code).toBe(0);
    expect(sent.length).toBeGreaterThan(0);
    for (const body of sent) expect(body).not.toHaveProperty("max_output_tokens");
  });

  it("still refuses a cap the person chose, with nothing sent", async () => {
    const { code, out, sent } = await ask(["--max-output-tokens", "4000"], false);
    expect(code).not.toBe(0);
    expect(out).toContain("does not support provider-side maxOutputTokens");
    expect(sent).toHaveLength(0);
  });

  it("still asks for the model's own limit on a route that takes a cap", async () => {
    const { code, sent } = await ask([], true);
    expect(code).toBe(0);
    expect(sent[0]).toHaveProperty("max_output_tokens", 8192);
  });
});

describe("the full-screen terminal at the --max-budget-usd limit", () => {
  it("says that the limit stopped the session, and pauses its scheduled tasks once", async () => {
    const tui = await openTui(["--model", "priced-model", "--max-budget-usd", "0.001"]);
    const fired: string[] = [];
    tui.controller.onScheduledFire?.((prompt) => {
      fired.push(prompt);
    });
    tui.controller.submit("hi");
    await vi.waitFor(
      () => {
        expect(tui.messages.some((message) => message.text.includes("PONG"))).toBe(true);
      },
      { timeout: 20_000 },
    );
    const calls = wire.length;
    const due = await tui.controller.scheduleTask!({
      prompt: "check the build",
      trigger: { kind: "once", at: Date.now() - 1 },
    });
    await tui.controller.scheduleTask!({
      prompt: "after deploy",
      trigger: { kind: "event", event: "deploy" },
    });
    await vi.waitFor(
      () => {
        expect(tui.text()).toContain("scheduled tasks are paused: the --max-budget-usd limit");
      },
      { timeout: 10_000 },
    );

    tui.controller.submit("again");
    await vi.waitFor(
      () => {
        expect(tui.text()).toContain(HARD_BUDGET_STOPPED_HEADLINE);
      },
      { timeout: 20_000 },
    );
    expect(tui.text()).toContain(
      "Hard spend cap reached ($0.0073 of $0.001 used via --max-budget-usd)",
    );
    expect(tui.text()).toContain("with a higher --max-budget-usd");
    expect(tui.text()).not.toContain("Details withheld");
    expect(tui.text()).not.toContain("Use /model to choose another model");

    expect(tui.controller.fireSchedulerEvent!("deploy")).toEqual([]);
    await new Promise((resolve) => {
      setTimeout(resolve, 4_500);
    }); // two more scheduler ticks
    expect(fired).toEqual([]);
    expect(tui.controller.listScheduledTasks!().find((task) => task.id === due.id)?.status).toBe(
      "pending",
    );
    expect(
      tui.messages.filter((message) => message.text.includes("scheduled tasks are paused")),
    ).toHaveLength(1);
    expect(wire).toHaveLength(calls);
  }, 60_000);

  it("keeps the limit's headlines for notifications, and says when only a model has no price", () => {
    const reached = formatTuiTurnError(
      new Error("turn failed", { cause: new ChatHardBudgetExceededError(0.05, 0.06) }),
    );
    expect(reached.split("\n")[0]).toBe(HARD_BUDGET_STOPPED_HEADLINE);
    expect(knownTurnFailureHeadline(HARD_BUDGET_STOPPED_HEADLINE)).toBe(
      HARD_BUDGET_STOPPED_HEADLINE,
    );
    const limit = createChatHardBudgetController({
      budgetUsd: 1,
      getContext: () => ({ providerId: "unpriced", model: "unpriced" }),
    });
    const unpriced = limit.wrapProvider({
      id: "unpriced",
      supports: ["text"],
      generate: async () => ({ content: "" }),
    });
    return expect(
      unpriced.generate({
        agent: { id: "a", name: "a", model: "unpriced", instructions: "" },
        messages: [],
        tools: [],
        modalities: ["text"],
      }),
    ).rejects.toSatisfy((error) => {
      const text = formatTuiTurnError(error);
      return (
        text.startsWith(HARD_BUDGET_UNPRICED_HEADLINE) &&
        text.includes("/model") &&
        !limit.isExceeded()
      );
    });
  });
});
