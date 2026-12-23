/**
 * A request that may not be sent again and gets no answer stays open for a second period of its first-byte limit, so an answer that starts
 * late still arrives and is paid for once. Each case counts the requests a stand-in `fetch` receives.
 */
import { describe, expect, it, vi } from "vitest";
import { runAgent } from "./framework.js";
import { createProviderFromModel, type CreateProviderFromModelOptions } from "./models.js";
import { ModelStreamStalledError } from "./model-stream-stall.js";
import type { ModelRequest } from "./types.js";

const LIMIT = 400;
/** `late` begins its answer after one period of the limit and before the end of a second one. */
type Answer = 503 | "silent" | "late" | "late middle";

const frame = (content: string, finish_reason: string | null = null): Uint8Array =>
  new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`,
  );

function standIn(...answers: readonly Answer[]) {
  let calls = 0;
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const answer = answers[Math.min(calls++, answers.length - 1)]!;
    if (answer === 503) return new Response("{}", { status: 503, headers: { "retry-after": "0" } });
    const parts =
      answer === "silent"
        ? []
        : answer === "late"
          ? [LIMIT * 1.5, frame("whole"), frame("", "stop")]
          : [frame("half "), LIMIT * 1.5, frame("and half"), frame("", "stop")];
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        let part = parts.shift();
        if (typeof part === "number") {
          const pause = part;
          await new Promise((resolve) => setTimeout(resolve, pause));
          part = parts.shift();
        }
        if (part instanceof Uint8Array) return controller.enqueue(part);
        if (answer !== "silent") return controller.close();
        await new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error), {
            once: true,
          }),
        );
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
}

async function ask(
  fetchStub: ReturnType<typeof standIn>,
  options: Partial<CreateProviderFromModelOptions>,
  request: Partial<ModelRequest> = {},
): Promise<{ readonly text: string } | { readonly error: unknown }> {
  const provider = createProviderFromModel("openrouter:stand-in", {
    env: { OPENROUTER_API_KEY: ["stand", "in"].join("-") },
    fetch: fetchStub as unknown as typeof fetch,
    firstByteTimeoutMs: LIMIT,
    streamIdleTimeoutMs: LIMIT,
    ...options,
  });
  let text = "";
  try {
    const messages = [{ role: "user", content: "hi" }];
    for await (const event of provider.stream!({ messages, ...request } as ModelRequest)) {
      if (event.kind === "model.stream.delta" && typeof event.content === "string")
        text += event.content;
      if (event.kind === "model.stream.retracted") text = "";
    }
    return { text };
  } catch (error) {
    return { error };
  }
}

describe("a silent request that is not sent again", () => {
  it.each([
    ["no retries", ["late"], { retry: { maxRetries: 0 } }, {}, 1],
    ["the retries are used up", [503, "late"], { retry: { maxRetries: 1 } }, {}, 2],
    ["it may not run twice", ["late"], {}, { metadata: { idempotent: false } }, 1],
  ] as const)("gets its late answer when %s", async (_why, answers, options, request, sent) => {
    const fetchStub = standIn(...answers);
    expect(await ask(fetchStub, options, request)).toEqual({ text: "whole" });
    expect(fetchStub).toHaveBeenCalledTimes(sent);
  });

  it("gets its late answer in a run when the retry is off", async () => {
    const fetchStub = standIn("late");
    const provider = createProviderFromModel("openrouter:stand-in", {
      env: { OPENROUTER_API_KEY: ["stand", "in"].join("-") },
      fetch: fetchStub as unknown as typeof fetch,
      firstByteTimeoutMs: LIMIT,
      retry: false,
    });
    const text = "Answer the user.";
    const spec = { name: "late", purpose: text, instructions: text, model: provider.id };
    const result = await runAgent(spec as never, "hi", { providers: [provider] } as never);
    expect(result.content).toBe("whole");
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("fails an answer that began and went silent after one period, as before", async () => {
    const fetchStub = standIn("late middle");
    const { error } = (await ask(fetchStub, { retry: { maxRetries: 0 } })) as { error: unknown };
    expect(error).toMatchObject({ phase: "idle", afterMs: LIMIT });
    expect((error as Error).message).not.toContain("waited twice");
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("is not ended by `timeoutMs` in the second period, and still is by `totalTimeoutMs`", async () => {
    const options = { retry: { maxRetries: 0 }, timeoutMs: LIMIT * 1.2 } as const;
    expect(await ask(standIn("late"), options)).toEqual({ text: "whole" });
    const outcome = await ask(standIn("silent"), {
      retry: { maxRetries: 0 },
      totalTimeoutMs: LIMIT * 1.3,
    });
    expect(String((outcome as { error: unknown }).error)).toContain("totalTimeoutMs");
  });

  it("fails after both periods, with the whole wait and the reason in the error", async () => {
    const fetchStub = standIn("silent");
    const { error } = (await ask(fetchStub, { retry: { maxRetries: 0 } })) as { error: unknown };
    expect(error).toBeInstanceOf(ModelStreamStalledError);
    expect(error).toMatchObject({ phase: "first-byte", afterMs: LIMIT * 2, attempts: 1 });
    expect((error as Error).message).toContain(
      "sent no first byte of its streamed answer within 0.8 s (firstByteTimeoutMs, waited twice; the request is not sent again)",
    );
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("ends at once when the caller stops it during the second period", async () => {
    const stop = new AbortController();
    const started = performance.now();
    setTimeout(() => stop.abort(new Error("stopped")), LIMIT * 1.2);
    const outcome = await ask(
      standIn("silent"),
      { retry: { maxRetries: 0 } },
      { signal: stop.signal },
    );
    expect(String((outcome as { error: unknown }).error)).not.toContain("no first byte");
    expect(performance.now() - started).toBeGreaterThanOrEqual(LIMIT);
  });

  it("one that is still sent again after the default retries waits one period, not two", async () => {
    const fetchStub = standIn(503, 503, 503, "silent");
    const started = performance.now();
    const { error } = (await ask(fetchStub, { retry: { sleep: async () => {} } })) as {
      error: unknown;
    };
    expect(error).toMatchObject({ afterMs: LIMIT, attempts: 2 });
    expect(fetchStub).toHaveBeenCalledTimes(5);
    expect(performance.now() - started).toBeLessThan(LIMIT * 2.9);
  });

  it("one that is sent again waits one period each time, as before", async () => {
    const fetchStub = standIn("silent", "late");
    const { error } = (await ask(fetchStub, {})) as { error: unknown };
    expect(error).toMatchObject({ afterMs: LIMIT, attempts: 2 });
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });
});
