/**
 * An answer that the Future AGI gateway began and that was cut is asked for once in the full screen: the gateway may
 * already have charged for it. Requests are counted where they would leave the machine. The process is hardened as
 * `omega` hardens itself, because the runtime's own retry read errors differently there.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hardenIntrinsics, InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./types.js";

const PART = "Part of an answer";
const WHOLE = "All of it.";
type Reply = 429 | 503 | "reset" | "cut after start" | "cut after text" | "whole";

interface Route {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}
const key = (...parts: string[]): string => parts.join("-");
const GATEWAY: Route = {
  args: ["--backend", "gateway"],
  env: { AGENTCC_API_KEY: key("sk", "agentcc", "stand", "in") },
};
const OWN_SERVER: Route = {
  args: ["--backend", "gateway", "--model", "own-model"],
  env: {
    OMEGA_MODEL_BASE_URL: "https://models.example/v1",
    OMEGA_MODEL_API_KEY: key("stand", "in"),
  },
};
const OPENAI: Route = {
  args: ["--backend", "openai", "--model", "gpt-4o"],
  env: { OPENAI_API_KEY: key("stand", "in") },
};
const VENDOR_THROUGH_GATEWAY: Route = { args: OPENAI.args, env: GATEWAY.env };

/** The events of one answer, as the Responses API or as Chat Completions sends them. */
function events(url: string, reply: Reply): string[] {
  const text = reply === "whole" ? WHOLE : PART;
  if (url.endsWith("/responses")) {
    const response = { id: "r", object: "response", model: "m", status: "in_progress", output: [] };
    const content = [{ type: "output_text", text, annotations: [] }];
    const item = { id: "i", type: "message", role: "assistant", status: "completed", content };
    const usage = { input_tokens: 5, output_tokens: 5, total_tokens: 10 };
    return [
      { type: "response.created", response },
      { type: "response.output_text.delta", item_id: "i", output_index: 0, delta: text },
      {
        type: "response.completed",
        response: { ...response, status: "completed", output: [item], usage },
      },
    ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  const chunk = (delta: object, finish: string | null = null): string =>
    `data: ${JSON.stringify({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return [
    chunk({ role: "assistant", content: "" }),
    chunk({ content: text }),
    `${chunk({}, "stop")}data: [DONE]\n\n`,
  ];
}

function respond(url: string, reply: Reply, dispatched: string | undefined): Response {
  const socketError = (message: string, code: string) =>
    new TypeError(message, { cause: Object.assign(new Error("socket"), { code }) });
  if (reply === "reset") throw socketError("fetch failed", "ECONNRESET");
  const evidence = dispatched === undefined ? {} : { "x-agentcc-dispatched": dispatched };
  if (typeof reply === "number")
    return Response.json({ error: { message: "refused" } }, { status: reply, headers: evidence });
  const all = events(url, reply);
  const pending = reply === "whole" ? all : all.slice(0, reply === "cut after start" ? 1 : 2);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = pending.shift();
      if (next !== undefined) controller.enqueue(new TextEncoder().encode(next));
      else if (reply === "whole") controller.close();
      else controller.error(socketError("terminated", "UND_ERR_SOCKET"));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", ...evidence } });
}

let root: string | undefined;
let controller: ChatTuiController | undefined;
beforeAll(() => void hardenIntrinsics());
afterEach(async () => {
  if (controller?.shutdown !== undefined) await controller.shutdown();
  else controller?.stop();
  controller = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (root !== undefined)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  root = undefined;
}, 60_000);

/** One message in the full screen: the requests it took, and what the screen kept. */
async function ask(route: Route, replies: readonly Reply[], dispatched?: string) {
  root = mkdtempSync(path.join(os.tmpdir(), "omega-gateway-cut-"));
  const workspace = path.join(root, "ws");
  const home = path.join(root, "home");
  mkdirSync(workspace);
  mkdirSync(home);
  execFileSync("git", ["-C", workspace, "init", "--quiet"], { stdio: "ignore" });
  vi.stubEnv("OMEGA_HOME", home);
  const sent: string[] = [];
  const fetchStub = (async (target: RequestInfo | URL, init?: RequestInit) => {
    const url = target instanceof Request ? target.url : String(target);
    if (typeof init?.body !== "string" || !/\/(?:responses|chat\/completions)$/u.test(url))
      return Response.json({ object: "list", data: [{ id: "openai/gpt-4o", object: "model" }] });
    sent.push(new URL(url).host);
    return respond(url, replies[sent.length - 1] ?? "whole", dispatched);
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetchStub);
  const shown: string[] = [];
  let live = "";
  let busy = false;
  const handlers: TuiEventHandlers = {
    onMessage: (message) => {
      const effect = message.liveStream ?? (message.role === "assistant" ? "discard" : "keep");
      if (effect === "fold" && live.trim().length > 0) shown.push(live);
      if (effect !== "keep") live = "";
      shown.push(message.text);
    },
    onStreamDelta: (text) => {
      live += text;
    },
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (status) => {
      if (status.busy !== undefined) busy = status.busy;
    },
    onApproval: () => {},
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
  };
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    OMEGA_HOME: home,
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
    OMEGA_NO_UPDATE_CHECK: "1",
    ...route.env,
  } as NodeJS.ProcessEnv;
  controller = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace, fetch: fetchStub, env },
    args: [...route.args, "--no-society-auto", "--lean"],
    workspaceRoot: workspace,
  });
  await controller.start(handlers);
  controller.submit("hello");
  await vi.waitFor(() => expect(busy).toBe(true), { timeout: 20_000 });
  await vi.waitFor(() => expect(busy).toBe(false), { timeout: 60_000 });
  return { requests: sent.length, hosts: [...new Set(sent)], out: shown.join("\n") };
}

const CUTS = ["cut after start", "cut after text"] as const;
const GATEWAY_HOST = "gateway.futureagi.com";

describe("full screen, a cut answer", { timeout: 90_000 }, () => {
  for (const reply of CUTS) {
    for (const dispatched of ["true", "false", undefined])
      it(`the gateway, ${reply}, dispatched ${dispatched ?? "not said"}: asked for once`, async () => {
        const { requests, hosts, out } = await ask(GATEWAY, [reply, "whole"], dispatched);
        expect({ requests, hosts }).toEqual({ requests: 1, hosts: [GATEWAY_HOST] });
        expect(out).toContain("the connection dropped before the answer was complete");
        expect(out).not.toContain(WHOLE);
        if (reply === "cut after text") expect(out).toContain(PART);
      });
    it(`a vendor's model through the gateway, ${reply}: asked for once`, async () => {
      const { requests, hosts } = await ask(VENDOR_THROUGH_GATEWAY, [reply, "whole"], "true");
      expect({ requests, hosts }).toEqual({ requests: 1, hosts: [GATEWAY_HOST] });
    });
    it.each([
      ["OpenAI", OPENAI, "api.openai.com"],
      ["a server of your own", OWN_SERVER, "models.example"],
    ] as const)(`%s, ${reply}: asked for again`, async (_name, route, host) => {
      const { requests, hosts, out } = await ask(route, [reply, "whole"]);
      expect({ requests, hosts }).toEqual({ requests: 2, hosts: [host] });
      expect(out).toContain(WHOLE);
    });
  }
});

describe("full screen, the gateway fails before an answer", { timeout: 90_000 }, () => {
  it.each([429, 503, "reset"] as const)("%s: sent again", async (reply) => {
    const { requests, hosts, out } = await ask(GATEWAY, [reply, reply, "whole"]);
    expect({ requests, hosts }).toEqual({ requests: 3, hosts: [GATEWAY_HOST] });
    expect(out).toContain(WHOLE);
  });
});
