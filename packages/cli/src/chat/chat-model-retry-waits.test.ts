/**
 * How long a chat waits before it sends a request again. A server that restarts takes seconds, so the tries after a lost
 * connection have to be spread over them; how often a request is sent does not depend on that.
 */
import {
  createProviderFromModel,
  createRetryingModelProvider,
  encodeAwsEventStreamMessage,
  hardenIntrinsics,
  type ModelRequest,
} from "@omega/core";
import { beforeAll, describe, expect, it } from "vitest";
import { chatModelRetryOptions, withLineModelRetry } from "./chat-model-retry.js";

const request: ModelRequest = {
  agent: { id: "chat", name: "Chat", instructions: "Answer.", model: "stand-in" },
  messages: [{ role: "user", content: "hello" }],
  tools: [],
  modalities: ["text"],
};
const failed = (code: string, name = "Error") =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code, name }) });
/** An answer that sends `frames` and then loses its connection. */
const cut = (frames: readonly Uint8Array[], contentType = "text/event-stream"): Response => {
  const pending = [...frames];
  return new Response(
    new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const next = pending.shift();
        if (next !== undefined) return controller.enqueue(next);
        const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
        controller.error(new TypeError("terminated", { cause }));
      },
    }),
    { headers: { "content-type": contentType } },
  );
};
const sse = (payload: Record<string, unknown>): Uint8Array =>
  new TextEncoder().encode(
    `${typeof payload.type === "string" ? `event: ${payload.type}\n` : ""}data: ${JSON.stringify(payload)}\n\n`,
  );
const aws = (type: string, payload: object): Uint8Array =>
  encodeAwsEventStreamMessage({
    headers: { ":message-type": "event", ":event-type": type },
    payload: JSON.stringify(payload),
  });
const chunk = (delta: object): Uint8Array =>
  sse({
    id: "c",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
const AWS_STREAM = "application/vnd.amazon.eventstream";
const FAILURES = {
  reset: () => failed("ECONNRESET"),
  closed: () => failed("UND_ERR_SOCKET"),
  refused: () =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), {
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
    }),
  "no reply in time": () => failed("UND_ERR_HEADERS_TIMEOUT", "HeadersTimeoutError"),
  "headers, then closed": () => cut([]),
  "start, then closed": (vendor: VendorName) => cut(FRAMES[vendor].start, FRAMES[vendor].type),
  "text, then closed": (vendor: VendorName) =>
    cut([...FRAMES[vendor].start, ...FRAMES[vendor].text], FRAMES[vendor].type),
} as const;
type Failure = keyof typeof FAILURES;

const VENDORS = {
  openrouter: ["openrouter:openai/gpt-4o-mini", "OPENROUTER_API_KEY"],
  openai: ["openai:gpt-4o-mini", "OPENAI_API_KEY"],
  anthropic: ["anthropic:claude-sonnet-4-5-20250929", "ANTHROPIC_API_KEY"],
  "anthropic without web tools": ["anthropic:claude-sonnet-4-5-20250929", "ANTHROPIC_API_KEY"],
  bedrock: ["bedrock:us.anthropic.claude-sonnet-4-5-20250929-v1:0", "AWS_BEARER_TOKEN_BEDROCK"],
} as const;
type VendorName = keyof typeof VENDORS;
const VENDOR_NAMES = Object.keys(VENDORS) as VendorName[];
interface Frames {
  readonly start: readonly Uint8Array[];
  readonly text: readonly Uint8Array[];
  readonly type?: string;
}
const ANTHROPIC: Frames = {
  start: [
    sse({
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "claude",
        content: [],
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    }),
    sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  ],
  text: [
    sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Part" } }),
  ],
};
const FRAMES: Record<VendorName, Frames> = {
  openrouter: {
    start: [chunk({ role: "assistant", content: "" })],
    text: [chunk({ content: "Part" })],
  },
  openai: {
    start: [
      sse({
        type: "response.created",
        response: { id: "r", object: "response", status: "in_progress", output: [] },
      }),
    ],
    text: [
      sse({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Part" }),
    ],
  },
  anthropic: ANTHROPIC,
  "anthropic without web tools": ANTHROPIC,
  bedrock: {
    type: AWS_STREAM,
    start: [aws("messageStart", { role: "assistant" })],
    text: [aws("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Part" } })],
  },
};

beforeAll(() => void hardenIntrinsics());

/** The waits, in ms, between the requests of one model call that always fails, or fails for `outageMs`. */
async function waitsOf(
  surface: "full screen" | "line mode",
  vendor: VendorName,
  failure: Failure,
  maxRetries = 3,
  outageMs = Number.POSITIVE_INFINITY,
): Promise<number[]> {
  const [model, key] = VENDORS[vendor];
  let sent = 0;
  let now = 0;
  let wire = "";
  const provider = createProviderFromModel(model, {
    env: {
      [key]: ["stand", "in", "key"].join("-"),
      AWS_REGION: "us-east-1",
      ...(vendor.endsWith("without web tools") ? { OMEGA_ANTHROPIC_SERVER_TOOLS: "off" } : {}),
    },
    retry: false,
    fetch: (async (target: unknown, init?: RequestInit) => {
      sent += 1;
      if (sent === 1) wire = String(target);
      if (vendor.startsWith("anthropic"))
        expect(String(init?.body).includes("web_search")).toBe(vendor === "anthropic");
      if (now >= outageMs) throw new Error("the server is back");
      const answer = FAILURES[failure](vendor);
      if (answer instanceof Response) return answer;
      throw answer;
    }) as unknown as typeof fetch,
  });
  const waits: number[] = [];
  const sleep = async (ms: number): Promise<void> => {
    now += ms;
    waits.push(Math.round(ms));
  };
  const chat =
    surface === "line mode"
      ? withLineModelRetry(provider, maxRetries, { sleep })
      : createRetryingModelProvider(provider, chatModelRetryOptions({ maxRetries, sleep }));
  await expect(
    (async () => {
      for await (const _ of chat.stream!(request)) void _;
    })(),
  ).rejects.toThrow(outageMs === Number.POSITIVE_INFINITY ? undefined : "the server is back");
  if (vendor === "openai") expect(wire).toContain("/responses");
  expect(sent).toBe(waits.length + 1);
  return waits;
}

describe("full screen: the tries after a closed connection outlast a server that restarts", () => {
  for (const vendor of VENDOR_NAMES)
    for (const failure of ["reset", "closed"] as const)
      it(`${vendor}: ${failure}`, async () => {
        const [first, second, third, ...more] = await waitsOf("full screen", vendor, failure);
        // Most often a kept-alive connection the server had closed: the first new try goes out at once.
        expect(first).toBeLessThanOrEqual(50);
        expect(second).toBeGreaterThanOrEqual(2_000);
        expect(third).toBeGreaterThanOrEqual(4_000);
        expect(more).toEqual([]);
      });
  for (const vendor of VENDOR_NAMES)
    for (const failure of ["headers, then closed", "start, then closed"] as const) {
      it(`${vendor}: ${failure}`, async () => {
        const [first, second, third, ...more] = await waitsOf("full screen", vendor, failure);
        expect(first).toBeGreaterThanOrEqual(1_000);
        expect(second).toBeGreaterThanOrEqual(2_000);
        expect(third).toBeGreaterThanOrEqual(4_000);
        expect(more).toEqual([]);
      });
      for (const outageMs of [3_000, 6_000])
        it(`${vendor}: ${failure}, for ${outageMs / 1_000} s`, async () => {
          const waits = await waitsOf("full screen", vendor, failure, 3, outageMs);
          expect(waits.length).toBe(outageMs === 3_000 ? 2 : 3);
        });
    }
  for (const vendor of VENDOR_NAMES)
    it(`${vendor}: an answer that broke off after its first text is not sent again`, async () => {
      expect(await waitsOf("full screen", vendor, "text, then closed")).toEqual([]);
    });
  for (const failure of ["refused", "no reply in time"] as const)
    it(`${failure}: keeps its shorter waits`, async () => {
      const [first, second, third] = await waitsOf("full screen", "openrouter", failure);
      expect(first).toBeLessThanOrEqual(500);
      expect(second).toBeLessThanOrEqual(1_000);
      expect(third).toBeLessThanOrEqual(2_000);
    });
});
const SENT_AGAIN = (Object.keys(FAILURES) as Failure[]).filter(
  (failure) => failure !== "text, then closed",
);

describe("line mode: the waits are the whole 0.5, 1 and 2 s", () => {
  for (const vendor of VENDOR_NAMES)
    for (const failure of SENT_AGAIN)
      it(`${vendor}: ${failure}`, async () => {
        expect(await waitsOf("line mode", vendor, failure)).toEqual([500, 1_000, 2_000]);
      });
});

describe("full screen: --max-retries is the count for every failure", () => {
  for (const vendor of VENDOR_NAMES)
    for (const failure of SENT_AGAIN)
      it(`${vendor}: ${failure}`, async () => {
        for (const maxRetries of [0, 1, 3, 5])
          expect(await waitsOf("full screen", vendor, failure, maxRetries)).toHaveLength(
            maxRetries,
          );
      });
});
