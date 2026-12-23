/**
 * One number holds for every reason to send a model call again: a refused request, one that went silent, and one that the
 * provider mended itself (`takeModelResend`). Each order of the three is sent through each layer that may send again.
 */
import { describe, expect, it } from "vitest";
import { chatCompletionsModel } from "./framework.js";
import { countModelResends, takeModelResend } from "./model-resend-allowance.js";
import { createRetryingModelProvider, namedModelRetries } from "./model-retry.js";
import { ModelStreamStalledError } from "./model-stream-stall.js";
import {
  resolveRuntimeModelRetryOptions,
  retryTransientModelCall,
} from "./model-transient-retry.js";
import { streamModelResponse } from "./streaming.js";
import type { ModelProvider, ModelRequest, ModelStreamEvent } from "./types.js";

type Reply = "busy" | "silent" | "mended";
const REPLIES: readonly Reply[] = ["busy", "silent", "mended"];
const request = { messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;

const ANSWER = [{ content: "ok" }, {}]
  .map((delta, index) => ({ index: 0, delta, finish_reason: index === 0 ? null : "stop" }))
  .map((choice) => ({ id: "c", object: "chat.completion.chunk", choices: [choice] }))
  .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
  .join("");

/** A provider whose server fails in the given order, then answers. */
function vendor(replies: readonly Reply[]) {
  let sent = 0;
  const provider = chatCompletionsModel({
    baseUrl: "http://127.0.0.1:9/v1",
    model: "m",
    retry: false,
    fetch: async () => {
      for (;;) {
        const reply = replies[sent++];
        if (reply === undefined)
          return new Response(ANSWER, { headers: { "content-type": "text/event-stream" } });
        if (reply === "busy") return new Response("{}", { status: 503 });
        if (reply === "silent")
          throw new ModelStreamStalledError({ phase: "first-byte", afterMs: 1 });
        if (!takeModelResend()) return new Response("{}", { status: 400 });
      }
    },
  });
  return { provider, sent: () => sent };
}
const read = async (events: AsyncIterable<ModelStreamEvent>): Promise<void> => {
  for await (const event of events) void event;
};
const sleep = async (): Promise<void> => {};
const wrapped = (inner: ModelProvider, most: number): ModelProvider =>
  createRetryingModelProvider(inner, {
    ...namedModelRetries(most),
    isAdditionalReplaySafe: () => true,
    sleep,
  });
const inRun = (provider: ModelProvider, most: number): Promise<void> =>
  retryTransientModelCall(() => read(streamModelResponse(provider, request)), {
    policy: { ...resolveRuntimeModelRetryOptions({ maxRetries: most }, {}), sleep },
  });
const LAYERS: Record<string, (provider: ModelProvider, most: number) => Promise<void>> = {
  "the retry wrapper": (provider, most) => read(wrapped(provider, most).stream!(request)),
  "the run's own retry": inRun,
  "the run's own retry over the wrapper": (provider, most) => inRun(wrapped(provider, most), most),
};

const orders = (length: number): Reply[][] =>
  length === 0 ? [[]] : orders(length - 1).flatMap((order) => REPLIES.map((r) => [...order, r]));

describe.each(Object.entries(LAYERS))("%s", { timeout: 60_000 }, (_name, send) => {
  it("sends a call no more than the number of retries and one", async () => {
    const over: string[] = [];
    for (const most of [0, 1, 2, 3])
      for (const order of orders(4)) {
        const { provider, sent } = vendor(order);
        await send(provider, most).catch(() => undefined);
        if (sent() > most + 1) over.push(`${most}: ${order.join(", ")}: ${sent()}`);
      }
    expect(over).toEqual([]);
  });

  it.each<[number, Reply[]]>([
    [1, ["mended"]],
    [1, ["silent"]],
    [2, ["mended", "silent"]],
    [2, ["silent", "mended"]],
    [3, ["busy", "mended", "silent"]],
  ])("with %i retries, %j still ends in the answer", async (most, order) => {
    const { provider, sent } = vendor(order);
    await send(provider, most);
    expect(sent()).toBe(order.length + 1);
  });
});

it("a resend needs room in the caller's own count too, and is taken from both", async () => {
  let left = 1;
  const own = { left: () => left, take: () => void (left -= 1) };
  const { provider, sent } = vendor(["mended", "mended"]);
  const stream = provider.stream!;
  provider.stream = (given) => countModelResends(own, () => stream.call(provider, given));
  await expect(read(wrapped(provider, 3).stream!(request))).rejects.toThrow("400");
  expect(sent()).toBe(2);
  expect(left).toBe(0);
});
