// Run in a fresh process: it hardens the built-in prototypes, as every `omega` command does, and that cannot be undone.
import { createServer } from "node:http";
import { hardenIntrinsics } from "../src/harden-intrinsics.ts";
import { createModelHttpFetch } from "../src/model-http-fetch.ts";
import { createRetryingModelProvider } from "../src/model-retry.ts";
import { ChatCompletionsCompatibleProvider } from "../src/models.ts";

hardenIntrinsics();

const answer = JSON.stringify({
  choices: [{ message: { role: "assistant", content: "back" }, finish_reason: "stop" }],
});

async function run({ fetchImpl, startsAgain, firstReset = false, maxRetries = 3 }) {
  let received = 0;
  const server = createServer((request, response) => {
    received++;
    if (firstReset && received === 1) {
      request.socket.resetAndDestroy();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(answer);
  });
  const listen = (port) => new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  await listen(0);
  const { port } = server.address();
  if (!firstReset) await new Promise((resolve) => server.close(resolve));
  let calls = 0;
  let waits = 0;
  const provider = createRetryingModelProvider(
    new ChatCompletionsCompatibleProvider({
      id: "local",
      model: "m",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      fetch: fetchImpl,
      token: async () => {
        calls++;
        return "none";
      },
    }),
    {
      maxRetries,
      sleep: async () => {
        waits++;
        if (startsAgain && waits === 1) await listen(port);
      },
    },
  );
  const text = await provider.generate({ messages: [], tools: [] }).then(
    (response) => response.content,
    (error) => error.cause?.code,
  );
  server.closeAllConnections();
  server.close();
  return { text, calls, waits, received };
}

const results = {};
for (const [name, fetchImpl] of [
  ["own", createModelHttpFetch()],
  ["default", undefined],
  ["native", globalThis.fetch],
]) {
  results[name] = {
    startsAgain: await run({ fetchImpl, startsAgain: true }),
    reset: await run({ fetchImpl, firstReset: true }),
    staysDown: await run({ fetchImpl }),
    noRetries: await run({ fetchImpl, maxRetries: 0 }),
  };
}
console.log(JSON.stringify(results));
