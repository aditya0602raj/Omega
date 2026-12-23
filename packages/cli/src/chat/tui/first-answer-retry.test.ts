import { describe, expect, it } from "vitest";
import { createRetryingModelProvider, trackModelFetch, type ModelProvider } from "@omega/core";
import { createFirstAnswerRetry } from "./first-answer-retry.js";

const refused = (): TypeError =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), {
      code: "ECONNREFUSED",
      syscall: "connect",
      address: "127.0.0.1",
      port: 11434,
    }),
  });

/** A chat provider over a server that refuses `refusals` connections; the waits move the clock. */
function chat() {
  let clock = 0;
  let refusals = 0;
  let waited = 0;
  const rule = createFirstAnswerRetry(() => clock);
  const send = trackModelFetch(async () => {
    if (refusals > 0) {
      refusals--;
      throw refused();
    }
    return new Response("{}");
  });
  const inner: ModelProvider = {
    id: "local",
    supports: [],
    async generate() {
      await send("http://127.0.0.1:11434/v1", { method: "POST", body: "{}" });
      rule.answered();
      return { content: "hello" };
    },
  };
  const provider = createRetryingModelProvider(inner, {
    connectionBackoff: {},
    isTransient: rule.isTransient,
    sleep: async (ms) => {
      clock += ms;
      waited += ms;
    },
  });
  return {
    async ask(refuse: number) {
      refusals = refuse;
      waited = 0;
      const text = await provider.generate({ messages: [], tools: [] } as never).then(
        (response) => response.content,
        (error: Error) => error.message,
      );
      return { text, waited };
    },
    later(ms: number) {
      clock += ms;
    },
  };
}

describe("createFirstAnswerRetry", () => {
  it("waits less than 3 s for a server that never answered, for each message", async () => {
    const session = chat();
    for (let message = 0; message < 3; message++) {
      const { text, waited } = await session.ask(Number.MAX_SAFE_INTEGER);
      expect(text).toBe("fetch failed");
      expect(waited).toBeGreaterThanOrEqual(1_000);
      expect(waited).toBeLessThan(3_000);
      session.later(10_000);
    }
  });

  it("asks once more before the first answer, and as often as the policy allows after it", async () => {
    const session = chat();
    expect((await session.ask(1)).text).toBe("hello");
    const restarted = await session.ask(3);
    expect(restarted.text).toBe("hello");
    expect(restarted.waited).toBeGreaterThanOrEqual(7_000);
    expect((await session.ask(4)).text).toBe("fetch failed");
  });

  it("two calls refused at the same moment each get their second try", () => {
    let clock = 0;
    const rule = createFirstAnswerRetry(() => clock);
    expect([rule.isTransient(refused()), rule.isTransient(refused())]).toEqual([true, true]);
    clock = 1_000;
    expect([rule.isTransient(refused()), rule.isTransient(refused())]).toEqual([false, false]);
    expect(rule.isTransient(Object.assign(new Error("busy"), { status: 503 }))).toBe(true);
  });
});
