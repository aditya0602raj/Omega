// README "Hello agent": the snippet runs as written, with no key and no network. The model's reply is
// recorded in OpenAI's wire format and served to the real OpenAI provider code, so the agent, the
// provider and the runtime all run; any other request that leaves this machine is refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { installNetworkGuard, replyExchange, withReplay } from "@omega/core/testing";
import { README_OPENAI_MODEL as MODEL } from "../_shared/models.ts";

installNetworkGuard();

test("the hello agent prints the model's one-sentence answer", async () => {
  const saved = process.env.OMEGA_MODEL;
  delete process.env.OMEGA_MODEL;
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
  try {
    await withReplay(
      { exchanges: [replyExchange(MODEL, { id: "01", text: "Hello, and welcome to Omega!" })] },
      () => import("./hello-agent.ts"),
    );
  } finally {
    console.log = log;
    if (saved !== undefined) process.env.OMEGA_MODEL = saved;
  }
  assert.deepEqual(lines, ["Hello, and welcome to Omega!"]);
});
