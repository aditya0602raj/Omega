/**
 * A chat on Amazon Bedrock, from the launch arguments to the requests that would leave the machine: line mode, `--json`
 * and the full-screen controller, each over a stand-in for Bedrock's ConverseStream. `sent` holds the model id of every
 * request, which is what the account is billed for.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeAwsEventStreamMessage, InMemoryMemoryStore } from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../../chat-command.js";
import { resolveChatBackend } from "../backend-resolution.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./types.js";
const MODEL = "amazon.nova-lite-v1:0";
const PART = "Part of an answer";
/**
 * One reply: a status, or a stream that ends cleanly (`end`) or by a dropped connection (`drop`) after the named point.
 */
type Reply = 500 | "whole" | `${"end" | "drop"} after ${"start" | "text" | "stop"}`;
const event = (type: string, payload: object): Uint8Array =>
  encodeAwsEventStreamMessage({
    headers: { ":message-type": "event", ":event-type": type },
    payload: JSON.stringify(payload),
  });
const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };
function respond(reply: Reply): Response {
  if (reply === 500) return Response.json({ message: "internal error" }, { status: 500 });
  const text = reply === "whole" ? "All of it." : PART;
  const frames = [
    event("messageStart", { role: "assistant" }),
    event("contentBlockDelta", { contentBlockIndex: 0, delta: { text } }),
    event("messageStop", { stopReason: "end_turn" }),
    event("metadata", { usage }),
  ];
  const sentFrames = reply.endsWith("start")
    ? 1
    : reply.endsWith("text")
      ? 2
      : reply.endsWith("stop")
        ? 3
        : 4;
  const pending = frames.slice(0, sentFrames);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = pending.shift();
      if (next !== undefined) return controller.enqueue(next);
      if (!reply.startsWith("drop")) return controller.close();
      const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
      controller.error(new TypeError("terminated", { cause }));
    },
  });
  return new Response(body, { headers: { "content-type": "application/vnd.amazon.eventstream" } });
}
const roots: string[] = [];
const controllers: ChatTuiController[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const controller of controllers.splice(0)) {
    if (controller.shutdown !== undefined) await controller.shutdown();
    else controller.stop();
  }
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});
/** A project and a home of its own, and a Bedrock that gives `replies` in turn (the last one from then on). */
function world(...replies: readonly Reply[]) {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-bedrock-chat-"));
  roots.push(root);
  const workspace = path.join(root, "ws");
  const home = path.join(root, "home");
  mkdirSync(workspace);
  mkdirSync(home);
  execFileSync("git", ["-C", workspace, "init", "--quiet"], { stdio: "ignore" });
  vi.stubEnv("OMEGA_HOME", home);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    OMEGA_HOME: home,
    AWS_BEARER_TOKEN_BEDROCK: ["bedrock", "stand", "in"].join("-"),
    AWS_REGION: "us-east-1",
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
    OMEGA_NO_UPDATE_CHECK: "1",
  } as NodeJS.ProcessEnv;
  const sent: string[] = [];
  const fetchStub = (async (target: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : String(target));
    if (typeof init?.body !== "string") return Response.json({ data: [] });
    const model = /^\/model\/([^/]+)\/converse/u.exec(url.pathname)?.[1];
    sent.push(
      url.host === "bedrock-runtime.us-east-1.amazonaws.com" && model !== undefined
        ? decodeURIComponent(model)
        : url.href,
    );
    return respond(replies[Math.min(sent.length, replies.length) - 1]!);
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetchStub);
  /** `omega chat` in line mode: one prompt, or typed lines when `lines` is given. */
  const line = async (args: readonly string[], lines?: Iterable<string>) => {
    let out = "";
    async function* stdin() {
      yield* lines ?? [];
    }
    const code = await chatCommand(
      [...(lines === undefined ? ["hello"] : []), ...args, "--no-tui", "--no-onboarding", "--lean"],
      {
        stdout: { write: (text: string) => ((out += text), true) },
        ...(lines !== undefined ? { stdin: stdin() } : {}),
        isTty: false,
        workspace,
        fetch: fetchStub,
        env,
      },
    );
    return { code, out };
  };
  /** The full-screen chat's controller; `turn` sends one message and waits until the turn is over. */
  const fullScreen = async (args: readonly string[]) => {
    const messages: string[] = [];
    let busy = false;
    const handlers: TuiEventHandlers = {
      onMessage: (message) => void messages.push(message.text),
      onStreamDelta: () => {},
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
    const controller = createLiveTuiController({
      io: { memory: new InMemoryMemoryStore(), workspace, fetch: fetchStub, env },
      args: [...args, "--no-society-auto", "--lean"],
      workspaceRoot: workspace,
    });
    controllers.push(controller);
    await controller.start(handlers);
    const turn = async (text: string) => {
      controller.submit(text);
      await vi.waitFor(() => expect(busy).toBe(true), { timeout: 10_000 });
      await vi.waitFor(() => expect(busy).toBe(false), { timeout: 40_000 });
    };
    return { controller, turn, said: () => messages.join("\n") };
  };
  return { env, workspace, sent, line, fullScreen };
}
const bedrock = (model: string, ...more: string[]) => [
  "--backend",
  "bedrock",
  "--model",
  model,
  ...more,
];
const times = (text: string, part: string): number => text.split(part).length - 1;
describe("what a Bedrock chat sends again", { timeout: 60_000 }, () => {
  const surfaces = {
    "line mode": async (chat: ReturnType<typeof world>, retries: string) =>
      (await chat.line(bedrock(MODEL, "--max-retries", retries))).out,
    "--json": async (chat: ReturnType<typeof world>, retries: string) =>
      (await chat.line(bedrock(MODEL, "--max-retries", retries, "--json"))).out,
    "full screen": async (chat: ReturnType<typeof world>, retries: string) => {
      const screen = await chat.fullScreen(bedrock(MODEL, "--max-retries", retries));
      await screen.turn("hello");
      return screen.said();
    },
  };
  for (const [surface, ask] of Object.entries(surfaces)) {
    for (const reply of [500, "end after start", "drop after start"] as const) {
      it(`${surface}: ${reply} is sent again once with --max-retries 1`, async () => {
        const failing = world(reply);
        await ask(failing, "1");
        expect(failing.sent).toEqual([MODEL, MODEL]);
        const recovering = world(reply, "whole");
        expect(await ask(recovering, "1")).toContain("All of it.");
        expect(recovering.sent).toEqual([MODEL, MODEL]);
      });
    }
    for (const reply of ["end after text", "drop after text", "drop after stop"] as const) {
      it(`${surface}: ${reply} is sent once, whatever the retry count`, async () => {
        const chat = world(reply, "whole");
        const shown = await ask(chat, "2");
        expect(chat.sent).toEqual([MODEL]);
        expect(shown).not.toContain("All of it.");
      });
    }
  }
  it("the backend adds no resend of its own with --max-retries 0", async () => {
    const chat = world(500);
    const args = bedrock(MODEL, "--max-retries", "0");
    const backend = await resolveChatBackend({ env: chat.env, workspace: chat.workspace }, args, {
      chatTurns: true,
    });
    if (!backend.ok) throw new Error(backend.message);
    const request = {
      agent: { id: "a", name: "a", model: MODEL, instructions: "Answer." },
      messages: [{ role: "user" as const, content: "hello" }],
      tools: [],
      modalities: ["text" as const],
    };
    await expect(backend.provider.generate(request)).rejects.toThrow("500");
    expect(chat.sent).toEqual([MODEL]);
  });
  it("line mode shows the part of a cut answer once", async () => {
    const chat = world("drop after text");
    const { out } = await chat.line(bedrock(MODEL));
    expect(chat.sent).toEqual([MODEL]);
    expect(times(out, PART)).toBe(1);
  });
});
