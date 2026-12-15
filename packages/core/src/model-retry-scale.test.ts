import { describe, expect, it } from "vitest";
import {
  Agent,
  ModelStreamInterruptedError,
  chatCompletionsModel,
  gatewayModel,
  runAgent,
  tool,
} from "./index.js";
import { createRetryingModelProvider } from "./model-retry.js";

function sseJson(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

describe("SDK default HTTP 429 retry, jitter, error.usage, and stream-cut resend", () => {
  it("gatewayModel and chatCompletionsModel retry HTTP 429 with jitter and report error.usage when exhausted", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "0" },
        });
      }
      const body =
        sseJson({
          id: "cmpl-1",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "ok after 429" },
              finish_reason: null,
            },
          ],
        }) +
        sseJson({
          id: "cmpl-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }) +
        "data: [DONE]\n\n";
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof globalThis.fetch;

    const gw = gatewayModel({
      id: "gw-429",
      model: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: mockFetch,
      retry: { baseDelayMs: 1 },
    });
    const out1 = await runAgent({ name: "a", instructions: "x", model: "gw-429" }, "hi", {
      providers: [gw],
    });
    expect(out1.content).toBe("ok after 429");
    expect(calls).toBe(2);

    // Exhausted 429 after a successful tool turn attaches prior usage to the thrown error
    let turnCalls = 0;
    const exhaustFetch = (async () => {
      turnCalls += 1;
      if (turnCalls === 1) {
        const body =
          sseJson({
            id: "cmpl-t1",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "tc1",
                      type: "function",
                      function: { name: "ping", arguments: "{}" },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }) +
          sseJson({
            id: "cmpl-t1",
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
          }) +
          "data: [DONE]\n\n";
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(JSON.stringify({ error: { message: "Still rate limited" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "0" },
      });
    }) as typeof globalThis.fetch;

    const ping = tool({ name: "ping", description: "ping", execute: async () => "pong" });
    const cc = chatCompletionsModel({
      id: "cc-429",
      model: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: exhaustFetch,
      retry: { maxRetries: 1, baseDelayMs: 1 },
    });
    let caught: unknown;
    try {
      await runAgent({ name: "a", instructions: "x", model: "cc-429", tools: [ping] }, "hi", {
        providers: [cc],
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const usage = (
      caught as { usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }
    ).usage;
    expect(usage?.totalTokens).toBe(52);
  });

  it("mid-stream transport cut maps TypeError: terminated to ModelStreamInterruptedError and resends cleanly when no user-visible text emitted", async () => {
    let toolRuns = 0;
    const calc = tool({
      name: "calc",
      description: "calc",
      execute: async () => {
        toolRuns += 1;
        return "42";
      },
    });
    let attempts = 0;
    const cutToolFetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        const encoder = new TextEncoder();
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(
                encoder.encode(
                  sseJson({
                    id: "c1",
                    choices: [
                      {
                        index: 0,
                        delta: {
                          role: "assistant",
                          tool_calls: [
                            {
                              index: 0,
                              id: "tc1",
                              type: "function",
                              function: { name: "calc", arguments: '{"x":' },
                            },
                          ],
                        },
                        finish_reason: null,
                      },
                    ],
                  }),
                ),
              );
            } else {
              const err = new TypeError("terminated");
              (err as { cause?: unknown }).cause = Object.assign(new Error("other side closed"), {
                code: "UND_ERR_SOCKET",
              });
              controller.error(err);
            }
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (attempts === 2) {
        const body =
          sseJson({
            id: "c2",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "tc1",
                      type: "function",
                      function: { name: "calc", arguments: "{}" },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }) +
          sseJson({ id: "c2", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) +
          "data: [DONE]\n\n";
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      const body =
        sseJson({
          id: "c3",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "answer is 42" },
              finish_reason: null,
            },
          ],
        }) +
        sseJson({ id: "c3", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
        "data: [DONE]\n\n";
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof globalThis.fetch;

    const provider = gatewayModel({
      id: "cut-gw",
      model: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: cutToolFetch,
      retry: false,
    });
    const out = await runAgent(
      { name: "a", instructions: "x", model: "cut-gw", tools: [calc] },
      "compute",
      { providers: [provider], modelRetry: { baseDelayMs: 1, maxDelayMs: 5 } },
    );
    expect(out.content).toBe("answer is 42");
    expect(toolRuns).toBe(1);
    expect(attempts).toBe(3);

    const cutTextFetch = (async () => {
      const encoder = new TextEncoder();
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(
              encoder.encode(
                sseJson({
                  id: "c-txt",
                  choices: [
                    {
                      index: 0,
                      delta: { role: "assistant", content: "partial text " },
                      finish_reason: null,
                    },
                  ],
                }),
              ),
            );
          } else {
            controller.error(new TypeError("terminated"));
          }
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof globalThis.fetch;

    const p2 = gatewayModel({
      id: "cut-txt",
      model: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: cutTextFetch,
      retry: false,
    });
    let textCutErr: unknown;
    try {
      await runAgent({ name: "a", instructions: "x", model: "cut-txt" }, "say hi", {
        providers: [p2],
        onModelStreamEvent: () => {},
        modelRetry: { baseDelayMs: 1, maxDelayMs: 5 },
      });
    } catch (e) {
      textCutErr = e;
    }
    expect(textCutErr).toBeInstanceOf(ModelStreamInterruptedError);
    expect((textCutErr as ModelStreamInterruptedError).code).toBe("MODEL_STREAM_INTERRUPTED");
    expect((textCutErr as ModelStreamInterruptedError).providerId).toBe("cut-txt");
  });

  it("applies default full jitter to both exponential backoff and Retry-After delays on default path", async () => {
    const delays: number[] = [];
    let attempt = 0;
    const provider = createRetryingModelProvider(
      {
        id: "stub:jitter",
        supports: ["text"],
        async generate() {
          attempt += 1;
          if (attempt === 1) {
            const err = Object.assign(new Error("rate limited"), {
              status: 429,
              replaySafe: true,
              retryAfterMs: 1000,
            });
            throw err;
          }
          if (attempt === 2) {
            const err = Object.assign(new Error("rate limited no header"), {
              status: 429,
              replaySafe: true,
            });
            throw err;
          }
          return {
            content: "ok",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      },
      {
        maxRetries: 3,
        baseDelayMs: 40,
        maxDelayMs: 500,
        random: () => 0.5,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    const res = await provider.generate({ messages: [{ role: "user", content: "hi" }] });
    expect(res.content).toBe("ok");
    expect(delays.length).toBe(2);
    // Attempt 1 has Retry-After: 1s + jitter (0.5 * 500ms = 250ms -> 1250ms, strictly > 1000ms)
    expect(delays[0]).toBeGreaterThan(1000);
    expect(delays[0]).toBeLessThanOrEqual(1500);
    // Attempt 2 has exponential backoff with full jitter (random=0.5 of 80ms = 40ms, strictly < 80ms)
    expect(delays[1]).toBeGreaterThan(0);
    expect(delays[1]).toBeLessThan(80);
  });
});
