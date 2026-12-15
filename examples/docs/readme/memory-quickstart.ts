// Keyless Omega Memory quickstart included in README.md.
import { FileMemoryStore } from "@omega/core";

export async function main(storePath = ".omega/memory-quickstart.json") {
  const store = new FileMemoryStore(storePath, { writeGate: { redactPii: true } }); // (1)
  await store.put({
    scope: "user",
    ownerId: "ada",
    kind: "semantic",
    content: "Prefers concise bullet summaries and UTC timestamps.",
    importance: 0.8,
    tags: ["preferences"],
  });
  const hits = await store.search({ text: "timestamps", scopes: ["user"], ownerId: "ada" }); // (2)
  console.log(`recalled (${hits.length}): ${hits[0]?.record.content}`);
  return hits;
}

if (process.argv[1] === import.meta.filename) await main();
