import { describe, expect, it } from "vitest";
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  StructuredResponsesProvider,
  type ModelRequest,
} from "./index.js";

const request = (extra: Partial<ModelRequest> = {}): ModelRequest => ({
  agent: { id: "place-test", name: "PlaceTest", instructions: "Rules.", model: "test" },
  messages: [
    { role: "system", content: "Rules." },
    { role: "user", content: "Hello." },
  ],
  tools: [
    {
      name: "zebra",
      description: "Zebra",
      inputSchema: { type: "object", properties: { z: { type: "string" } } },
    },
    {
      name: "alpha",
      description: "Alpha",
      inputSchema: { type: "object", properties: { a: { type: "string" } } },
    },
  ],
  modalities: ["text"],
  ...extra,
});

describe("stable prompt-cache prefix key placement", () => {
  it("places tools before messages on Chat Completions", async () => {
    let raw = "";
    const provider = new ChatCompletionsCompatibleProvider({
      id: "chat",
      model: "test",
      baseUrl: "https://model.invalid",
      fetch: async (_url, init) => {
        raw = String(init?.body);
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      },
    });
    await provider.generate(request());
    const keys = Object.keys(JSON.parse(raw));
    expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("messages"));
  });

  it("places instructions and tools before input on Responses", async () => {
    let raw = "";
    const provider = new StructuredResponsesProvider({
      id: "resp",
      model: "test",
      baseUrl: "https://model.invalid",
      fetch: async (_url, init) => {
        raw = String(init?.body);
        return Response.json({ output: [] });
      },
    });
    await provider.generate(request());
    const keys = Object.keys(JSON.parse(raw));
    expect(keys.indexOf("instructions")).toBeLessThan(keys.indexOf("input"));
    expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("input"));
  });

  it("places system and tools before messages and per-call thinking/max_tokens controls on Anthropic", async () => {
    let raw = "";
    const provider = new AnthropicMessagesProvider({
      id: "anth",
      model: "test",
      baseUrl: "https://model.invalid",
      authMode: "apiKey",
      token: () => "fixture",
      thinkingBudget: 2048,
      fetch: async (_url, init) => {
        raw = String(init?.body);
        return Response.json({
          id: "m1",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
        });
      },
    });
    await provider.generate(request({ maxOutputTokens: 4096 }));
    const keys = Object.keys(JSON.parse(raw));
    expect(keys.indexOf("system")).toBeLessThan(keys.indexOf("messages"));
    expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("messages"));
    expect(keys.indexOf("messages")).toBeLessThan(keys.indexOf("max_tokens"));
    expect(keys.indexOf("messages")).toBeLessThan(keys.indexOf("thinking"));
  });
});
