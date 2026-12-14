import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProviderFromModel } from "./models.js";
import {
  carryProviderRequestMask,
  composeProviderText,
  isProviderMaskRefusal,
  maskModelRequestForProvider,
  refreshProviderRequestMask,
  registerKnownSecretValuesSource,
  resetKnownSecretValuesSourcesForTests
} from "./provider-secret-mask.js";
import { toolResultMessageToSafeText } from "./model-provider-media.js";
import type { Message, ModelRequest } from "./types.js";

let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = process.env;
  process.env = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (/key|token|secret|pass|auth|cred/i.test(key)) {
      delete process.env[key];
    }
  }
  resetKnownSecretValuesSourcesForTests();
});

afterEach(() => {
  resetKnownSecretValuesSourcesForTests();
  process.env = savedEnv;
});

function makeRequest(messages: Message[]): ModelRequest {
  return {
    agent: { id: "scale-agent", name: "scale-agent", instructions: "Be concise.", model: "openrouter:openai/gpt-4o-mini" },
    messages,
    tools: [],
    modalities: ["text"]
  };
}

function makeToolMessage(index: number, sizeChars = 4096): Message {
  const unit = `tool-output-segment-${index}-ok-0123456789abcdef `;
  const repeats = Math.ceil(sizeChars / unit.length);
  return {
    role: "tool",
    toolCallId: `call_${index}`,
    name: "read_file",
    content: unit.repeat(repeats).slice(0, sizeChars)
  };
}

describe("provider secret masking incremental scale and correctness", () => {
  it("keeps 400K-character openrouter stream path within 2x of no-credential baseline", async () => {
    const messages: Message[] = [
      { role: "system", content: "You are a helpful coding assistant." },
      { role: "user", content: "Inspect the repository outputs." }
    ];
    for (let i = 0; i < 100; i += 1) {
      messages.push(makeToolMessage(i, 4096));
    }

    const sseBody = [
      'data: {"id":"cmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\n',
      'data: {"id":"cmpl-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n',
      "data: [DONE]\n\n"
    ].join("");

    const mockFetch: typeof fetch = async () =>
      new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } });

    const provider = createProviderFromModel("openrouter:openai/gpt-4o-mini", {
      apiKey: "fixture-unused-inline-key",
      fetch: mockFetch
    });

    const runStreamOnce = async (): Promise<void> => {
      const req = makeRequest([...messages]);
      for await (const _chunk of provider.stream(req)) {
        // drain
      }
    };

    // Warm up JIT
    await runStreamOnce();

    // Measure 0-credential baseline (10 calls)
    const rounds = 10;
    const t0Base = performance.now();
    for (let r = 0; r < rounds; r += 1) {
      await runStreamOnce();
    }
    const baseMs = performance.now() - t0Base;

    // Register 1 credential and warm up first-turn memo
    const cred = ["sk", "fixture", "scale", "credential", "alpha-one-example"].join("-");
    registerKnownSecretValuesSource(() => [cred]);
    await runStreamOnce();

    // Measure 1-credential steady-state (10 calls)
    const t0Masked = performance.now();
    for (let r = 0; r < rounds; r += 1) {
      await runStreamOnce();
    }
    const maskedMs = performance.now() - t0Masked;

    // Acceptance: 400K-character context with 1 credential costs no more than 2x the no-credential baseline.
    // Allow a tiny absolute floor (+5 ms) for sub-millisecond timing jitter on fast runners.
    expect(maskedMs).toBeLessThanOrEqual(Math.max(baseMs * 2, baseMs + 5));
  });

  it("scales masking per turn with new messages rather than full conversation length over 10 turns", () => {
    const cred = ["sk", "fixture", "turn", "credential", "beta-two-example"].join("-");
    registerKnownSecretValuesSource(() => [cred]);

    const conversation: Message[] = [
      { role: "system", content: "System instructions for multi-turn scale check." },
      { role: "user", content: "Begin multi-turn tool run." }
    ];

    const turnDurations: number[] = [];
    for (let turn = 0; turn < 10; turn += 1) {
      // Append 10 new 4KB tool results per turn (up to 400KB by turn 10)
      for (let k = 0; k < 10; k += 1) {
        conversation.push(makeToolMessage(turn * 10 + k, 4096));
      }
      const req = makeRequest([...conversation]);
      const start = performance.now();
      const masked = maskModelRequestForProvider(req);
      // Simulate wrapper layers carrying and re-entering the mask
      const carried1 = carryProviderRequestMask(masked, { ...masked });
      const carried2 = maskModelRequestForProvider(carried1);
      // Simulate Chat Completions tool serializer
      for (const msg of carried2.messages) {
        if (msg.role === "tool") {
          toolResultMessageToSafeText(msg);
        }
      }
      turnDurations.push(performance.now() - start);
    }

    // Turn 10 (400KB total, 40KB new) should stay well under 25ms and close to Turn 1 cost
    const turn10 = turnDurations[9]!;
    expect(turn10).toBeLessThan(25);
  });

  it("still refuses JSON-escaped credential synthesis after clean raw scan", () => {
    const key = ["n", "QWERTYUIOPLKJHG1234"].join("");
    registerKnownSecretValuesSource(() => [key]);
    const req = makeRequest([
      { role: "tool", toolCallId: "call_json_escape", content: "prefix\nQWERTYUIOPLKJHG1234 suffix" }
    ]);
    let caught: unknown;
    try {
      maskModelRequestForProvider(req);
    } catch (error) {
      caught = error;
    }
    expect(isProviderMaskRefusal(caught)).toBe(true);
  });

  it("masks credentials registered mid-run on the next call and on refreshProviderRequestMask", () => {
    const firstKey = ["first", "fixture", "secret", "value", "11111111"].join("-");
    const secondKey = ["second", "fixture", "secret", "value", "22222222"].join("-");
    const active = [firstKey];
    registerKnownSecretValuesSource(() => [...active]);

    const sharedTool: Message = {
      role: "tool",
      toolCallId: "call_midrun",
      content: `a=${firstKey} b=${secondKey}`
    };

    const turn1 = maskModelRequestForProvider(makeRequest([sharedTool]));
    expect(turn1.messages[0]?.content).toBe(`a=[redacted] b=${secondKey}`);

    // Register second credential mid-run
    active.push(secondKey);

    // Refreshing the existing bound request must mask the newly added credential
    const refreshed = refreshProviderRequestMask(turn1);
    expect(refreshed.messages[0]?.content).toBe("a=[redacted] b=[redacted]");

    // And a fresh turn reusing the same caller message object must also mask both
    const turn2 = maskModelRequestForProvider(makeRequest([sharedTool]));
    expect(turn2.messages[0]?.content).toBe("a=[redacted] b=[redacted]");
  });

  it("invalidates per-message memo on in-place content or part mutation", () => {
    const key = ["mutated", "fixture", "secret", "value", "33333333"].join("-");
    registerKnownSecretValuesSource(() => [key]);

    const mutableTool: { role: "tool"; toolCallId: string; content: string } = {
      role: "tool",
      toolCallId: "call_mut",
      content: "safe initial text"
    };
    const r1 = maskModelRequestForProvider(makeRequest([mutableTool]));
    expect(r1.messages[0]?.content).toBe("safe initial text");

    // Mutate string content in place
    mutableTool.content = `leaked ${key}`;
    const r2 = maskModelRequestForProvider(makeRequest([mutableTool]));
    expect(r2.messages[0]?.content).toBe("leaked [redacted]");

    // Mutate text part in place
    const part: { type: "text"; text: string } = { type: "text", text: "safe part" };
    const partTool: Message = { role: "tool", toolCallId: "call_mut_part", content: [part] };
    const r3 = maskModelRequestForProvider(makeRequest([partTool]));
    expect(composeProviderText(r3.messages[0]!, [(r3.messages[0]!.content as { type: "text"; text: string }[])[0]!.text])).toBe("safe part");

    part.text = `leaked ${key}`;
    const r4 = maskModelRequestForProvider(makeRequest([partTool]));
    expect((r4.messages[0]!.content as { type: "text"; text: string }[])[0]!.text).toBe("leaked [redacted]");
  });
});
