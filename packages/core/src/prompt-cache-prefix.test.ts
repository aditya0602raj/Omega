import { describe, expect, it } from "vitest";
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  StructuredResponsesProvider,
  orderedPromptSchema,
  orderedPromptTools,
  type ModelRequest,
  type ModelToolSchema,
} from "./index.js";

function makeTool(name: string, schema: Record<string, unknown>): ModelToolSchema {
  return {
    name,
    description: `Run ${name}`,
    inputSchema: schema as ModelToolSchema["inputSchema"],
  };
}

function makeRequest(tools: ModelToolSchema[]): ModelRequest {
  return {
    agent: { id: "cache-test", name: "CacheTest", instructions: "Be precise.", model: "test" },
    messages: [
      { role: "system", content: "System policy." },
      { role: "user", content: "First question." },
    ],
    tools,
    modalities: ["text"],
  };
}

describe("stable provider prompt prefixes", () => {
  it("orderedPromptTools and orderedPromptSchema canonicalize order independently of registration order", () => {
    const a = makeTool("zebra", {
      type: "object",
      required: ["b"],
      properties: { b: { type: "string" }, a: { type: "number" } },
    });
    const b = makeTool("alpha", {
      properties: { a: { type: "number" }, b: { type: "string" } },
      type: "object",
      required: ["b"],
    });
    expect(orderedPromptTools([a, b]).map((t) => t.name)).toEqual(["alpha", "zebra"]);
    expect(JSON.stringify(orderedPromptSchema(a.inputSchema))).toBe(
      JSON.stringify(orderedPromptSchema(b.inputSchema)),
    );
  });

  it("emits byte-identical wire prefixes regardless of tool registration or schema property order across Chat, Responses, and Anthropic", async () => {
    const toolA1 = makeTool("zeta.tool", {
      type: "object",
      properties: { y: { type: "string" }, x: { type: "number" } },
      required: ["x"],
    });
    const toolB1 = makeTool("alpha.tool", {
      type: "object",
      properties: { b: { type: "boolean" }, a: { type: "string" } },
    });
    const toolA2 = makeTool("zeta.tool", {
      required: ["x"],
      properties: { x: { type: "number" }, y: { type: "string" } },
      type: "object",
    });
    const toolB2 = makeTool("alpha.tool", {
      properties: { a: { type: "string" }, b: { type: "boolean" } },
      type: "object",
    });

    for (const wire of ["chat", "responses", "anthropic"] as const) {
      const captured: string[] = [];
      const fetchImpl: typeof fetch = async (_url, init) => {
        captured.push(String(init?.body ?? ""));
        return Response.json(
          wire === "anthropic"
            ? { id: "m1", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }
            : wire === "chat"
              ? { choices: [{ message: { content: "ok" } }] }
              : { output: [] },
        );
      };
      const base = {
        id: `test-${wire}`,
        model: "test",
        baseUrl: "https://model.invalid",
        fetch: fetchImpl,
      };
      const provider =
        wire === "anthropic"
          ? new AnthropicMessagesProvider({ ...base, authMode: "apiKey", token: () => "fixture" })
          : wire === "chat"
            ? new ChatCompletionsCompatibleProvider(base)
            : new StructuredResponsesProvider(base);

      await provider.generate(makeRequest([toolA1, toolB1]));
      await provider.generate(makeRequest([toolB2, toolA2]));
      expect(captured).toHaveLength(2);
      expect(captured[0]).toBe(captured[1]);
    }
  });

  it("pins canonical collision suffixes on Chat, Responses, and Anthropic regardless of tool registration order", async () => {
    const firstOrder = [
      makeTool("records/lookup", { type: "object" }),
      makeTool("records.lookup", { type: "object" }),
    ];
    const secondOrder = [
      makeTool("records.lookup", { type: "object" }),
      makeTool("records/lookup", { type: "object" }),
    ];

    for (const wire of ["chat", "responses", "anthropic"] as const) {
      const captured: string[] = [];
      const fetchImpl: typeof fetch = async (_url, init) => {
        captured.push(String(init?.body ?? ""));
        return Response.json(
          wire === "anthropic"
            ? { id: "m1", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }
            : wire === "chat"
              ? { choices: [{ message: { content: "ok" } }] }
              : { output: [] },
        );
      };
      const base = {
        id: `col-${wire}`,
        model: "test",
        baseUrl: "https://model.invalid",
        fetch: fetchImpl,
      };
      const provider =
        wire === "anthropic"
          ? new AnthropicMessagesProvider({ ...base, authMode: "apiKey", token: () => "fixture" })
          : wire === "chat"
            ? new ChatCompletionsCompatibleProvider(base)
            : new StructuredResponsesProvider(base);

      await provider.generate(makeRequest(firstOrder));
      await provider.generate(makeRequest(secondOrder));
      expect(captured[0]).toBe(captured[1]);
    }
  });
});
