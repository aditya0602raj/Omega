/**
 * How often a line chat or a script sends one model call, for every order of failures up to five long: what 1.9.0 did
 * without `--max-retries`, and never more than the number plus one with it. The failures are those of a real provider
 * over a stand-in `fetch`; only a silence is thrown at once, where the provider would wait for its limit.
 */
import {
  chatCompletionsModel,
  hardenIntrinsics,
  type ModelRequest,
  ModelStreamStalledError,
} from "@omega/core";
import { beforeAll, describe, expect, it } from "vitest";
import { sendOnceAfterText, withLineModelRetry } from "./chat-model-retry.js";

/** Silent before anything came, while the model thought or after some text; and the same three for a lost connection. */
const FAILURES = [
  "silent",
  "silent thinking",
  "silent text",
  "503",
  "lost",
  "lost thinking",
  "lost text",
] as const;
type Failure = (typeof FAILURES)[number];
type Outcome = readonly [sends: number, answered: boolean];

const isSilent = (failure: Failure): boolean => failure.startsWith("silent");
const showsText = (failure: Failure): boolean => failure.endsWith("text");

/**
 * Every order of `kinds` that is one to `length` long. An order that already ended the call by `rule` is not made
 * longer: what would come next is never asked for, and the shorter one is checked.
 */
function orders(
  kinds: readonly Failure[],
  length: number,
  rule: (order: readonly Failure[]) => Outcome,
): Failure[][] {
  let last: Failure[][] = [[]];
  const all: Failure[][] = [];
  for (let n = 0; n < length; n += 1) {
    last = last
      .filter((order) => rule(order)[1])
      .flatMap((order) => kinds.map((kind) => [...order, kind]));
    all.push(...last);
  }
  return all;
}

/**
 * What 1.9.0 did, as measured on the published command: four tries, and a try that went silent was sent once more at
 * once. Silent again ended the call; any other failure was the end of that try. `terminal` is the one thing that is
 * different since: text printed at a terminal cannot be taken back, so an answer that broke off after it is the last.
 */
function asIn190(failures: readonly Failure[], terminal: boolean): Outcome {
  let sends = 0;
  for (let tries = 0; tries < 4; tries += 1) {
    let failure = failures[sends++];
    if (failure === undefined) return [sends, true];
    if (terminal && showsText(failure)) return [sends, false];
    if (!isSilent(failure)) continue;
    failure = failures[sends++];
    if (failure === undefined) return [sends, true];
    if (isSilent(failure) || (terminal && showsText(failure))) return [sends, false];
  }
  return [sends, false];
}

/** With a number every request counts, a silent one too. Two silences in a row still end the call. */
function withNumber(failures: readonly Failure[], most: number, terminal: boolean): Outcome {
  for (let sends = 1; sends <= most + 1; sends += 1) {
    const failure = failures[sends - 1];
    if (failure === undefined) return [sends, true];
    const before = failures[sends - 2];
    if (isSilent(failure) && before !== undefined && isSilent(before)) return [sends, false];
    if (terminal && showsText(failure)) return [sends, false];
  }
  return [most + 1, false];
}

const frame = (delta: object, finish_reason: string | null = null): Uint8Array =>
  new TextEncoder().encode(
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
  );
const START = frame({ role: "assistant", content: "" });
const THOUGHT = frame({ reasoning_content: "Let me see" });
const PART = frame({ content: "Part of an answer" });
/** An answer of `frames` that ends well, or by `error`. */
const answer = (frames: readonly Uint8Array[], error?: Error): Response => {
  const left = [...frames];
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = left.shift();
        if (next !== undefined) controller.enqueue(next);
        else if (error !== undefined) controller.error(error);
        else controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
};

/** What the server does for `failure`, or for none left. */
function reply(failure: Failure | undefined): Response {
  if (failure === undefined)
    return answer([START, frame({ content: "All of it." }), frame({}, "stop")]);
  if (failure === "503") return new Response("{}", { status: 503 });
  const error = isSilent(failure)
    ? new ModelStreamStalledError({
        phase: failure === "silent" ? "first-byte" : "idle",
        afterMs: 1,
      })
    : Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
  if (failure === "silent") throw error;
  if (failure === "lost") throw new TypeError("fetch failed", { cause: error });
  return answer([START, failure.endsWith("thinking") ? THOUGHT : PART], error);
}

/** Sends one call that fails with `failures` in turn and is then answered, the way `omega chat` puts its layers. */
async function send(
  failures: readonly Failure[],
  maxRetries: number | undefined,
  script: boolean,
): Promise<Outcome> {
  let sends = 0;
  const leaf = chatCompletionsModel({
    baseUrl: "http://127.0.0.1:9/v1",
    model: "m",
    retry: false,
    fetch: async () => reply(failures[sends++]),
  });
  sendOnceAfterText(leaf);
  const provider = withLineModelRetry(leaf, maxRetries, { script, sleep: async () => {} });
  const request = { messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;
  let text = "";
  try {
    for await (const event of provider.stream!(request)) {
      if (event.kind === "model.stream.retracted") text = "";
      if (event.kind === "model.stream.delta") text += event.content ?? "";
    }
  } catch {
    return [sends, false];
  }
  expect(text, failures.join(", ")).toBe("All of it.");
  return [sends, true];
}

/** The orders whose outcome is not the one `wanted`, each with both outcomes. */
async function different(
  all: readonly Failure[][],
  sent: (order: readonly Failure[]) => Promise<Outcome>,
  wanted: (order: readonly Failure[]) => Outcome,
): Promise<string[]> {
  const wrong: string[] = [];
  for (const [n, order] of all.entries()) {
    // Nothing here waits for a timer, so let the test runner have its turn now and then.
    if (n % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
    const [is, want] = [await sent(order), wanted(order)];
    if (is[0] !== want[0] || is[1] !== want[1])
      wrong.push(`${order.join(", ")}: ${is} not ${want}`);
  }
  return wrong;
}

beforeAll(() => {
  hardenIntrinsics();
});

describe("one model call of a line chat", { timeout: 120_000 }, () => {
  const few = ["silent", "silent text", "503", "lost text"] as const;
  /** Every order up to three long; up to five with fewer kinds; up to eight, the longest call of 1.9.0, with two. */
  const table = (rule: (order: readonly Failure[]) => Outcome): Failure[][] => {
    const all = [
      ...orders(FAILURES, 3, rule),
      ...orders(few, 5, rule),
      ...orders(["silent", "503"], 8, rule),
    ];
    return [...new Map(all.map((order) => [order.join(), order])).values()];
  };

  it.each([
    ["silent, 503", 3, true],
    ["silent, silent", 2, false],
    ["silent, 503, silent", 4, true],
    ["503, silent, 503, silent, 503", 6, true],
    ["silent, 503, silent, 503, silent, 503, silent", 8, true],
    ["silent, 503, silent, 503, silent, 503, silent, 503", 8, false],
    ["503, 503, 503, silent", 5, true],
    ["503, 503, 503, 503", 4, false],
  ] as const)(
    "the published 1.9.0 with %s: %i requests, answered: %s",
    (order, sends, answered) => {
      expect(asIn190(order.split(", ") as Failure[], false)).toEqual([sends, answered]);
    },
  );

  it.each([
    ["a script", true],
    ["a terminal, up to the first printed text,", false],
  ] as const)("without a number %s sends every order as often as 1.9.0", async (_, script) => {
    const rule = (order: readonly Failure[]) => asIn190(order, !script);
    expect(await different(table(rule), (order) => send(order, undefined, script), rule)).toEqual(
      [],
    );
  });

  it.each([0, 1, 2, 3])(
    "with --max-retries %i no order is sent more than that again",
    async (most) => {
      for (const script of [true, false]) {
        const rule = (order: readonly Failure[]) => withNumber(order, most, !script);
        const all = table(rule);
        expect(Math.max(...all.map((order) => rule(order)[0]))).toBe(most + 1);
        expect(await different(all, (order) => send(order, most, script), rule)).toEqual([]);
      }
    },
  );
});
