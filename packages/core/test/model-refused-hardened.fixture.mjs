// Run in a fresh process: it hardens the built-in prototypes, as every `omega` command does, and that cannot be undone.
import { createServer } from "node:http";
import { hardenIntrinsics } from "../src/harden-intrinsics.ts";
import { createModelHttpFetch } from "../src/model-http-fetch.ts";
import { createRetryingModelProvider } from "../src/model-retry.ts";
import { ChatCompletionsCompatibleProvider } from "../src/models.ts";

hardenIntrinsics();

const server = createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
await new Promise((resolve) => server.close(resolve));

const tries = {};
for (const [name, fetchImpl] of [
  ["own", createModelHttpFetch()],
  ["default", undefined],
  ["native", globalThis.fetch],
]) {
  tries[name] = 0;
  const provider = createRetryingModelProvider(
    new ChatCompletionsCompatibleProvider({
      id: "local",
      model: "m",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      fetch: fetchImpl,
      token: async () => {
        tries[name]++;
        return "none";
      },
    }),
    { maxRetries: 3, sleep: async () => {} },
  );
  const error = await provider.generate({ messages: [], tools: [] }).catch((thrown) => thrown);
  if (error.cause?.code !== "ECONNREFUSED") throw error;
}
console.log(JSON.stringify(tries));
