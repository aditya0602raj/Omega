// README "Omega Memory": a FileMemoryStore keeps a fact on disk, and a later run whose memory policy recalls
// the "user" scope gets it back. The model is a local stand-in, so no API key. From the checkout root:
// node --import tsx --import ./examples/docs/_shared/workspace-preload.mjs examples/docs/readme/memory.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agent, FileMemoryStore, runAgent, type ModelProvider } from "@future-agi/omega-core";

export async function main(path = join(mkdtempSync(join(tmpdir(), "omega-memory-")), "memory.json")) {
  const memory = new FileMemoryStore(path); // (1)
  await memory.put({ scope: "user", ownerId: "ada", content: "Ada prefers aisle seats.", tags: [], importance: 0.8 });

  const offline: ModelProvider = { id: "offline", supports: ["text"], generate: async () => ({ content: "Noted." }) }; // (2)
  const concierge = agent({
    name: "Concierge", instructions: "Answer from memory.", model: "offline",
    memory: { enabled: true, scopes: ["user"] } // (3)
  });
  const later = await runAgent(concierge, "Which seats do I like?", { providers: [offline], memory: new FileMemoryStore(path), run: { userId: "ada" } });
  console.log(`recalled: ${later.memoriesRecalled?.map((record) => record.content).join(", ")}`); // (4)
  return later;
}

if (process.argv[1] === import.meta.filename) await main();
