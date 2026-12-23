/**
 * The runtime's own retry and the retry wrapper under it, in a process hardened as the `omega` command hardens itself:
 * an error that names itself nowhere is sent again there too, and the two layers share one count.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  ChatCompletionsCompatibleProvider,
  createRetryingModelProvider,
  hardenIntrinsics,
  InMemoryMemoryStore,
  InMemoryTraceSink,
  type ModelProvider,
  OmegaRuntime,
  ProviderRegistry,
} from "./index.js";
import type { RuntimeModelRetryOptions } from "./model-transient-retry.js";

beforeAll(() => void hardenIntrinsics());

type Step = 500 | 503 | "cut" | "ok" | "silent" | "half-silent";
const frame = (content: string, finish_reason: string | null = null): Uint8Array =>
  new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`,
  );
function reply(step: Step): Response {
  if (typeof step === "number")
    return Response.json({ error: { message: "internal error" } }, { status: step });
  const frames =
    step === "silent"
      ? []
      : step === "cut" || step === "half-silent"
        ? [frame("half ")]
        : [frame("whole"), frame("", "stop")];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = frames.shift();
      if (next !== undefined) controller.enqueue(next);
      else if (step === "ok") controller.close();
      else if (step === "silent" || step === "half-silent") return new Promise<void>(() => {});
      else controller.error(new TypeError("terminated"));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
/**
 * A provider whose server takes one of `steps` for each request, the last one from then on: `cut` drops after some text,
 * `silent` sends nothing, `half-silent` goes silent after some text.
 */
function standIn(steps: readonly Step[]): { readonly provider: ModelProvider; sent: number } {
  const server = {
    sent: 0,
    provider: new ChatCompletionsCompatibleProvider({
      id: "stand-in",
      baseUrl: "http://127.0.0.1:9/v1",
      model: "m",
      apiKey: "k",
      firstByteTimeoutMs: 40,
      streamIdleTimeoutMs: 40,
      fetch: (async () =>
        reply(steps[Math.min(server.sent++, steps.length - 1)]!)) as unknown as typeof fetch,
    }),
  };
  return server;
}
async function run(provider: ModelProvider, modelRetry: RuntimeModelRetryOptions) {
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    memory: new InMemoryMemoryStore(),
    trace: new InMemoryTraceSink(),
    modelRetry: { ...modelRetry, sleep: async () => {} },
  });
  const agent = { id: "a", name: "A", instructions: "Answer.", model: provider.id };
  return await runtime.run(agent, { input: "hi" }, { onModelStreamEvent: () => {} });
}
const wrapped = (inner: ModelProvider, maxRetries: number): ModelProvider =>
  createRetryingModelProvider(inner, {
    maxRetries,
    sleep: async () => {},
    isAdditionalReplaySafe: () => true,
  });

describe("retry of a model call in a hardened process", () => {
  it("the runtime sends an HTTP 500 again, and stops at its count", async () => {
    const recovering = standIn([500, 500, "ok"]);
    expect((await run(recovering.provider, { maxRetries: 2 })).content).toBe("whole");
    expect(recovering.sent).toBe(3);
    const failing = standIn([500]);
    await expect(run(failing.provider, { maxRetries: 2 })).rejects.toThrow(/500/);
    expect(failing.sent).toBe(3);
  });
  it("the runtime sends an answer cut after some text again once, when asked to", async () => {
    const server = standIn(["cut", "ok"]);
    const output = await run(server.provider, { maxRetries: 1, resendStreamCutAfterOutput: true });
    expect(output.content).toBe("whole");
    expect(server.sent).toBe(2);
  });
  it("an accessor of the error's own still keeps it from being sent again", async () => {
    let sent = 0;
    const provider: ModelProvider = {
      id: "stand-in",
      supports: ["text"],
      generate: async () => {
        sent += 1;
        const error = Object.assign(new Error("failed: 500"), { status: 500 });
        throw Object.defineProperty(error, "name", { get: () => "Error" });
      },
    };
    await expect(run(provider, { maxRetries: 2 })).rejects.toThrow(/500/);
    expect(sent).toBe(1);
  });
});

describe("two retry layers over one model call", () => {
  it.each([
    [["cut", 500, "ok"], 1, 2],
    [["cut", 500, 500, "ok"], 2, 3],
    [["cut", 500], 3, 4],
    [[500], 3, 4],
  ] as const)(
    "%j with a wrapper of %i retries is sent %i times",
    async (steps, maxRetries, sent) => {
      const server = standIn(steps);
      const retry = { maxRetries: 1, resendStreamCutAfterOutput: true };
      await expect(run(wrapped(server.provider, maxRetries), retry)).rejects.toThrow(/500/);
      expect(server.sent).toBe(sent);
    },
  );
  it("the count is the call's own: a later call of the run has all its retries", async () => {
    const server = standIn(["cut", "ok", 500, 500, "ok"]);
    const retrying = wrapped(server.provider, 2);
    const retry = { maxRetries: 1, resendStreamCutAfterOutput: true };
    await run(retrying, retry);
    expect((await run(retrying, retry)).content).toBe("whole");
    expect(server.sent).toBe(5);
  });
});

// The full screen of `omega chat` runs with this: an answer that has begun is paid for a second time at most once.
const oncePaid = { maxRetries: 1, resendStreamCutAfterOutput: true };
describe("one count for refused, cut and silent requests", () => {
  it.each([
    [["half-silent", "cut", "ok"], 6, 2, false],
    [["cut", "half-silent", "ok"], 6, 2, false],
    [["cut", "silent", "ok"], 6, 2, false],
    [["cut", "cut", "ok"], 6, 2, false],
    [["cut", 503, "ok"], 6, 3, true],
    [["half-silent", 503, "ok"], 6, 3, true],
    [["half-silent", 503, "cut", "ok"], 6, 3, false],
    [["silent", "cut", "ok"], 6, 3, true],
    [["silent", "cut", "ok"], 1, 2, false],
    [["silent", "cut", 503, "ok"], 2, 3, false],
    [["silent", 503, "silent", "ok"], 6, 3, false],
    [[503, "cut", "ok"], 2, 3, true],
    [[503, "silent", 503, "ok"], 2, 3, false],
    [["silent", "ok"], 0, 1, false],
    [["half-silent", "ok"], 0, 1, false],
    [["cut", "ok"], 0, 1, false],
  ] as const)(
    "full screen: %j with %i retries is sent %i times",
    async (steps, retries, sent, answered) => {
      for (const layers of [1, 2]) {
        const server = standIn(steps);
        // A layer that streams on its own keeps the wrapper under it, as in a chat on the routes only core builds.
        let provider = wrapped(server.provider, retries);
        if (layers === 2) {
          const inner = provider;
          const layer = Object.create(inner) as ModelProvider;
          layer.stream = (request) => inner.stream!(request);
          provider = wrapped(layer, retries);
        }
        const outcome = await run(provider, oncePaid).then(
          (output) => output.content,
          () => undefined,
        );
        expect([server.sent, outcome], `${layers} wrappers`).toEqual([
          sent,
          answered ? "whole" : undefined,
        ]);
      }
    },
  );
  it.each([
    [["half-silent", 503, "ok"], 2, 3, true],
    [["half-silent", 503, "ok"], 1, 2, false],
    [["silent", "ok"], 0, 1, false],
    [["silent", "ok"], 1, 2, true],
    [[503, "silent", "ok"], 1, 2, false],
  ] as const)(
    "a run: %j with %i retries is sent %i times",
    async (steps, retries, sent, answered) => {
      const server = standIn(steps);
      const outcome = await run(wrapped(server.provider, retries), {}).then(
        (output) => output.content,
        () => undefined,
      );
      expect([server.sent, outcome]).toEqual([sent, answered ? "whole" : undefined]);
    },
  );
  it.each([
    [["silent", "ok"], 0, 1, false],
    [["silent", "ok"], 1, 2, true],
    [["silent", 500, "ok"], 1, 2, false],
    [["silent", 500, "ok"], 2, 3, true],
    [["silent", 500, "silent", "ok"], 5, 3, false],
    [[500, "silent", "ok"], 1, 2, false],
  ] as const)(
    "a provider without a wrapper: %j with modelRetry %i is sent %i times",
    async (steps, retries, sent, answered) => {
      const server = standIn(steps);
      const outcome = await run(server.provider, { maxRetries: retries }).then(
        (output) => output.content,
        () => undefined,
      );
      expect([server.sent, outcome]).toEqual([sent, answered ? "whole" : undefined]);
    },
  );
  it.each([
    [["silent", 500], 5],
    [[500, "silent", 500, "silent", 500, "silent"], 7],
    [["silent"], 2],
  ] as const)(
    "a provider without a wrapper: %j with no number given is sent %i times, as before",
    async (steps, sent) => {
      const server = standIn(steps);
      await expect(run(server.provider, {})).rejects.toThrow();
      expect(server.sent).toBe(sent);
    },
  );
});
