// README "Omega Memory": the fact stored through one FileMemoryStore is recalled, through the agent's
// memory policy, by a run that opens the same file with a new store. No key and no network: the model
// is the snippet's own stand-in.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "./memory.ts";

test("the stored fact is recalled by a later run through the user-scope memory policy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "readme-memory-"));
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    const path = join(dir, "memory.json");
    const run = await main(path);
    assert.equal(run.content, "Noted.");
    assert.deepEqual(run.memoriesRecalled?.map((record) => [record.scope, record.ownerId, record.content]),
      [["user", "ada", "Ada prefers aisle seats."]]);
    assert.deepEqual(lines, ["recalled: Ada prefers aisle seats."]);
    assert.ok(existsSync(path), "the fact is kept on disk");
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run for another user recalls nothing from the same file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "readme-memory-"));
  const log = console.log;
  console.log = () => {};
  try {
    const path = join(dir, "memory.json");
    await main(path);
    const { agent, FileMemoryStore, runAgent } = await import("@future-agi/omega-core");
    const offline = { id: "offline", supports: ["text"] as const, generate: async () => ({ content: "Noted." }) };
    const concierge = agent({ name: "Concierge", instructions: "Answer from memory.", model: "offline", memory: { enabled: true, scopes: ["user"] } });
    const other = await runAgent(concierge, "Which seats do I like?", { providers: [offline], memory: new FileMemoryStore(path), run: { userId: "grace" } });
    assert.equal(other.memoriesRecalled, undefined);
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
});
