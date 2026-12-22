import { describe, expect, it } from "vitest";
import { createProviderFromModel } from "./models.js";
import type { ModelRequest } from "./types.js";

// The `openrouter:` route marks Anthropic models with the native provider's default breakpoints. Each test captures
// the serialized POST body and never contacts the service.

const tools = ["read", "write"].map((name) => ({
  name,
  description: name,
  inputSchema: { type: "object" },
}));
const conversation = [
  { role: "system", content: "You are a careful assistant." },
  { role: "user", content: "First question." },
  { role: "assistant", content: "First answer." },
  { role: "user", content: "Second question." },
] satisfies ModelRequest["messages"];

function request(model: string, extra: Partial<ModelRequest> = {}): ModelRequest {
  return {
    agent: { id: "fixture", name: "Fixture", instructions: "", model },
    messages: conversation,
    modalities: ["text"],
    tools,
    ...extra,
  };
}

async function body(
  model: string,
  req: ModelRequest,
  stream = false,
): Promise<Record<string, unknown>> {
  let sent = "";
  const provider = createProviderFromModel(`openrouter:${model}`, {
    apiKey: "placeholder",
    env: {},
    retry: false,
    fetch: async (_url, init) => {
      sent = String(init?.body);
      if (stream)
        return new Response("data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      return Response.json({ choices: [{ message: { content: "done" } }] });
    },
  });
  if (stream) {
    for await (const _event of provider.stream!(req)) {
      /* drain */
    }
  } else await provider.generate(req);
  return JSON.parse(sent) as Record<string, unknown>;
}

const markers = (sent: Record<string, unknown>) =>
  (JSON.stringify(sent).match(/"cache_control"/g) ?? []).length;
const marker = { type: "ephemeral" };
const anthropic = "anthropic/claude-sonnet-4.5";

describe("openrouter: Anthropic prompt-cache default", () => {
  it.each([false, true])(
    "marks the system text, last tool and last message by default (stream: %s)",
    async (stream) => {
      const sent = await body(anthropic, request(anthropic), stream);
      expect(markers(sent)).toBe(3);
      const messages = sent.messages as { role: string; content: unknown }[];
      expect(messages[0]).toEqual({
        role: "system",
        content: [{ type: "text", text: "You are a careful assistant.", cache_control: marker }],
      });
      expect(messages.at(-1)).toEqual({
        role: "user",
        content: [{ type: "text", text: "Second question.", cache_control: marker }],
      });
      expect((sent.tools as Record<string, unknown>[]).map((tool) => tool.cache_control)).toEqual([
        undefined,
        marker,
      ]);
      // The same bytes as a caller asking for every breakpoint.
      expect(sent).toEqual(
        await body(
          anthropic,
          request(anthropic, { promptCache: { breakpoints: ["system", "tools", "lastMessage"] } }),
          stream,
        ),
      );
    },
  );

  it("keeps the default when promptCache sets only a key", async () => {
    expect(
      markers(await body(anthropic, request(anthropic, { promptCache: { key: "session" } }))),
    ).toBe(3);
  });

  it("leaves non-Anthropic models unmarked", async () => {
    for (const model of [
      "openai/gpt-4o",
      "google/gemini-2.5-pro",
      "meta-llama/llama-3.3-70b-instruct",
    ]) {
      expect(markers(await body(model, request(model)))).toBe(0);
    }
  });

  it("leaves a mixed fallback list unmarked", async () => {
    const provider = createProviderFromModel(`openrouter:${anthropic}`, {
      apiKey: "placeholder",
      env: {},
      retry: false,
      openRouter: { models: [anthropic, "openai/gpt-4o"] },
      fetch: async (_url, init) => {
        expect(String(init?.body)).not.toContain("cache_control");
        return Response.json({ choices: [{ message: { content: "done" } }] });
      },
    });
    await provider.generate(request(anthropic));
  });

  it("is turned off by promptCache.breakpoints: [] and by agent.promptCaching: false", async () => {
    expect(
      markers(await body(anthropic, request(anthropic, { promptCache: { breakpoints: [] } }))),
    ).toBe(0);
    const off = request(anthropic);
    expect(
      markers(await body(anthropic, { ...off, agent: { ...off.agent!, promptCaching: false } })),
    ).toBe(0);
  });

  it("lets a caller's own breakpoints replace the default", async () => {
    const sent = await body(
      anthropic,
      request(anthropic, { promptCache: { breakpoints: ["system"] } }),
    );
    expect(markers(sent)).toBe(1);
    expect((sent.messages as { content: unknown }[])[0]!.content).toEqual([
      { type: "text", text: "You are a careful assistant.", cache_control: marker },
    ]);
  });

  it("sends no marker on a single tool-less call, so it never pays for a cache write", async () => {
    const single = request(anthropic, {
      messages: [{ role: "user", content: "One question." }],
      tools: [],
    });
    expect(markers(await body(anthropic, single))).toBe(0);
  });

  it("never sends more than Anthropic's four cache_control blocks", async () => {
    const long: ModelRequest["messages"] = [
      { role: "system", content: "First system." },
      { role: "system", content: "Second system." },
      ...Array.from({ length: 30 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `Turn ${i}.`,
      })),
      {
        role: "user",
        content: [
          { type: "text", text: "Look." },
          { type: "image", url: "https://example.invalid/x.png" },
        ],
      },
    ];
    const many = Array.from({ length: 12 }, (_, i) => ({
      name: `tool_${i}`,
      description: "t",
      inputSchema: { type: "object" },
    }));
    for (const stream of [false, true]) {
      const count = markers(
        await body(anthropic, request(anthropic, { messages: long, tools: many }), stream),
      );
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(4);
    }
  });
});
