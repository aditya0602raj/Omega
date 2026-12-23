/**
 * A stream whose first byte never comes: a retry that is off sends once, and a retry count that someone gave covers it
 * together with refused requests. Omega's own default count does not: there it comes on top, so that nobody who set
 * nothing has fewer tries than before. Each case counts the requests a stand-in `fetch` receives.
 */
import { describe, expect, it, vi } from "vitest";
import { chatCompletionsModel, gatewayModel, runAgent } from "./framework.js";
import {
  createRetryingModelProvider,
  defaultModelRetries,
  markSendsOnce,
  namedModelRetries,
} from "./model-retry.js";
import { createProviderFromModel } from "./models.js";
import { generateViaStream, streamModelResponse } from "./streaming.js";
import type { ModelProvider, ModelRequest } from "./types.js";

type Answer = 503 | "silent";
type Retry = Parameters<typeof createProviderFromModel>[1] extends infer O
  ? O extends { retry?: infer R }
    ? R
    : never
  : never;

const KEY = ["stall", "count", "placeholder"].join("-");
const env = {
  AWS_BEARER_TOKEN_BEDROCK: KEY,
  AWS_REGION: "us-east-1",
  COHERE_API_KEY: KEY,
  OPENAI_API_KEY: KEY,
};
const MODELS = ["openai:gpt-4o-mini", "cohere:command-a", "bedrock:amazon.nova-lite-v1:0"] as const;

/** A `fetch` that gives `answers` in turn (the last one from then on); a silent one ends only when the call is aborted. */
function standIn(answers: readonly Answer[]) {
  let calls = 0;
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const answer = answers[Math.min(calls++, answers.length - 1)];
    if (answer === 503)
      return Promise.resolve(new Response("{}", { status: 503, headers: { "retry-after": "0" } }));
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error), {
        once: true,
      });
    });
  });
}

function build(
  model: string,
  fetchStub: ReturnType<typeof standIn>,
  retry: Retry | undefined,
  extraEnv: Record<string, string> = {},
): ModelProvider {
  return createProviderFromModel(model, {
    env: { ...env, ...extraEnv },
    fetch: fetchStub as unknown as typeof fetch,
    firstByteTimeoutMs: 40,
    ...(retry !== undefined ? { retry } : {}),
  });
}

const direct = async (provider: ModelProvider): Promise<void> => {
  const request = { messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;
  await expect(
    (async () => {
      for await (const event of provider.stream!(request)) void event;
    })(),
  ).rejects.toThrow();
};
const throughRunAgent = async (provider: ModelProvider): Promise<void> => {
  const spec = {
    name: "stall",
    purpose: "Answer the user.",
    instructions: "Answer the user.",
    model: provider.id,
  };
  await expect(runAgent(spec as never, "hi", { providers: [provider] } as never)).rejects.toThrow();
};

describe.each(MODELS)(
  "%s: a stream that never starts counts as a resend",
  { timeout: 30_000 },
  (model) => {
    for (const [path, send] of [
      ["the provider", direct],
      ["runAgent", throughRunAgent],
    ] as const) {
      it(`${path}: retry false sends once`, async () => {
        const calls = standIn(["silent"]);
        await send(build(model, calls, false));
        expect(calls).toHaveBeenCalledTimes(1);
      });
      it(`${path}: OMEGA_MODEL_RETRY=off sends once`, async () => {
        const calls = standIn(["silent"]);
        await send(build(model, calls, undefined, { OMEGA_MODEL_RETRY: "off" }));
        expect(calls).toHaveBeenCalledTimes(1);
      });
      it(`${path}: maxRetries 0 sends once`, async () => {
        const calls = standIn(["silent"]);
        await send(build(model, calls, { maxRetries: 0 }));
        expect(calls).toHaveBeenCalledTimes(1);
      });
      it(`${path}: maxRetries 2 with a stalled start between refusals sends three times`, async () => {
        const calls = standIn([503, "silent", 503]);
        await send(build(model, calls, { maxRetries: 2 }));
        expect(calls).toHaveBeenCalledTimes(3);
      });
      it(`${path}: maxRetries 1 spent on a refusal leaves nothing for a stalled start`, async () => {
        const calls = standIn([503, "silent"]);
        await send(build(model, calls, { maxRetries: 1 }));
        expect(calls).toHaveBeenCalledTimes(2);
      });
      it(`${path}: the default still sends a stalled start once more, and no more than once`, async () => {
        const calls = standIn(["silent"]);
        await send(build(model, calls, undefined));
        expect(calls).toHaveBeenCalledTimes(2);
      });
      it.each([
        [["silent", 503], 5],
        [[503, 503, 503, "silent"], 5],
        [["silent", 503, "silent"], 3],
      ] as const)(`${path}: %j with nothing set is sent %i times`, async (answers, sent) => {
        const calls = standIn(answers);
        await send(build(model, calls, { sleep: async () => {} }));
        expect(calls).toHaveBeenCalledTimes(sent);
      });
    }
  },
);

/** A caller's layer around a provider: it hands each call on and has no mark of its own. */
const layered = (inner: ModelProvider): ModelProvider => ({
  id: inner.id,
  supports: inner.supports,
  generate: (request) => inner.generate(request),
  stream: async function* (request) {
    yield* inner.stream!(request);
  },
});
const read = async (provider: ModelProvider): Promise<void> => {
  const request = { messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;
  await expect(
    (async () => {
      for await (const event of streamModelResponse(provider, request)) void event;
    })(),
  ).rejects.toThrow();
};
describe("a provider built with its retry off", { timeout: 30_000 }, () => {
  const local = { baseUrl: "http://127.0.0.1:9/v1", model: "m", firstByteTimeoutMs: 40 };
  const routes: Record<string, (fetchStub: typeof fetch) => ModelProvider> = {
    chatCompletionsModel: (fetchStub) =>
      chatCompletionsModel({ ...local, fetch: fetchStub, retry: false }),
    gatewayModel: (fetchStub) =>
      gatewayModel({ ...local, env: {}, fetch: fetchStub, retry: false }),
    "gatewayModel with OMEGA_MODEL_RETRY=off": (fetchStub) =>
      gatewayModel({ ...local, env: { OMEGA_MODEL_RETRY: "off" }, fetch: fetchStub }),
    "the Responses API": (fetchStub) =>
      gatewayModel({ ...local, env: {}, apiMode: "responses", fetch: fetchStub, retry: false }),
    createProviderFromModel: (fetchStub) =>
      build("openai:gpt-4o-mini", fetchStub as unknown as ReturnType<typeof standIn>, false),
  };
  for (const [name, make] of Object.entries(routes))
    it(`${name}: a silent request is sent once, also under a layer`, async () => {
      for (const around of [(provider: ModelProvider) => provider, layered])
        for (const send of [read, throughRunAgent]) {
          const calls = standIn(["silent"]);
          await send(around(make(calls as unknown as typeof fetch)));
          expect(calls).toHaveBeenCalledTimes(1);
        }
    });
  it.each([
    "openai:gpt-4o-mini",
    "anthropic:claude-sonnet-4-5",
    "azure:gpt-4o-mini",
    "google:gemini-2.5-flash",
    "groq:openai/gpt-oss-20b",
    "openrouter:openai/gpt-4o-mini",
    "xai:grok-4",
    "deepseek:deepseek-chat",
    "mistral:mistral-small-latest",
    "cohere:command-a",
    "bedrock:amazon.nova-lite-v1:0",
  ])("%s: a silent request is sent once, also under a layer", async (model) => {
    const azure = {
      AZURE_OPENAI_API_KEY: KEY,
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    };
    const apiKey = model.startsWith("bedrock:") ? {} : { apiKey: KEY };
    for (const around of [(provider: ModelProvider) => provider, layered])
      for (const send of [read, throughRunAgent]) {
        const calls = standIn(["silent"]);
        const provider = createProviderFromModel(model, {
          env: { ...env, ...azure },
          ...apiKey,
          fetch: calls as unknown as typeof fetch,
          firstByteTimeoutMs: 40,
          retry: false,
        });
        await send(around(provider));
        expect(calls).toHaveBeenCalledTimes(1);
      }
  });
  it.each(Object.entries(routes))(
    "%s: an internal call uses the generate a program put on it",
    async (_, make) => {
      const request = { messages: [{ role: "user", content: "hi" }] } as unknown as ModelRequest;
      const mine = vi.fn(async () => ({ content: "mine" }));
      const calls = standIn([503]);
      const provider = make(calls as unknown as typeof fetch);
      provider.generate = mine;
      // The chat turns the retry off for a provider that was built that way already.
      for (const asked of [
        provider,
        createRetryingModelProvider(provider),
        markSendsOnce(provider),
        Object.assign(markSendsOnce(make(calls as unknown as typeof fetch)), { generate: mine }),
      ])
        expect((await generateViaStream(asked, request)).content).toBe("mine");
      expect(mine).toHaveBeenCalledTimes(4);
      expect(calls).not.toHaveBeenCalled();
      // With a `stream` of its own beside it, the program streams, as in any other provider.
      provider.stream = async function* () {
        yield { kind: "model.stream.delta", content: "streamed" };
        yield { kind: "model.stream.completed", response: { content: "streamed" } };
      };
      expect((await generateViaStream(provider, request)).content).toBe("streamed");
      expect(mine).toHaveBeenCalledTimes(4);
    },
  );
  it.each([
    [["silent"], { maxRetries: 2 }, 2],
    [["silent", 503], { maxRetries: 2 }, 3],
    [["silent", 503], { maxRetries: 0 }, 1],
    [["silent"], { baseDelayMs: 1 }, 2],
    [["silent"], false, 1],
  ] as const)(
    "in a run that sets its own retry: %j with %j is sent %i times",
    async (answers, modelRetry, sent) => {
      for (const around of [(provider: ModelProvider) => provider, layered]) {
        const calls = standIn(answers);
        const provider = around(build("openai:gpt-4o-mini", calls, false));
        const text = "Answer the user.";
        const spec = { name: "own", purpose: text, instructions: text, model: provider.id };
        const retry =
          modelRetry === false ? false : { baseDelayMs: 1, maxDelayMs: 1, ...modelRetry };
        await expect(
          runAgent(spec as never, "hi", { providers: [provider], modelRetry: retry } as never),
        ).rejects.toThrow();
        expect(calls).toHaveBeenCalledTimes(sent);
      }
    },
  );
  it("a retry wrapper put around it still sends the silent request again", async () => {
    const calls = standIn(["silent"]);
    await read(
      createRetryingModelProvider(build("openai:gpt-4o-mini", calls, false), { baseDelayMs: 1 }),
    );
    expect(calls).toHaveBeenCalledTimes(2);
  });
});

describe("whose number a count is", { timeout: 30_000 }, () => {
  it.each([
    ["Omega's default", defaultModelRetries(1), 3],
    ["a program's number", { maxRetries: 1 }, 2],
    ["a user's number", namedModelRetries(1), 2],
    ["a number over the default", { ...defaultModelRetries(6), maxRetries: 1 }, 2],
    ["a user's number over the default", { ...defaultModelRetries(6), ...namedModelRetries(1) }, 2],
  ] as const)("%s", async (_whose, retry, sent) => {
    const calls = standIn([503, "silent"]);
    await read(build("openai:gpt-4o-mini", calls, { ...retry, sleep: async () => {} }));
    expect(calls).toHaveBeenCalledTimes(sent);
  });
});
