// README "Hello agent": one agent answers one question on a real model. Run it with OPENAI_API_KEY set,
// or set OMEGA_MODEL to another vendor:model and that vendor's key. hello-agent.test.ts runs it with no
// key: it serves recorded OpenAI replies to the real OpenAI provider code.
import { runAgent } from "@future-agi/omega-core";

const model = process.env.OMEGA_MODEL ?? "openai:gpt-6.3-astra";
const result = await runAgent(
  { name: "Greeter", instructions: "Answer in one short sentence.", model },
  "Say hello to someone who just installed Omega.",
);
console.log(result.content);
