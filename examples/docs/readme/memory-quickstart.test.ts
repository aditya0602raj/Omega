import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "./memory-quickstart.ts";

test("README keyless memory quickstart persists and recalls the stored fact", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-readme-mem-"));
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => logs.push(args.map(String).join(" ")));
  try {
    const hits = await main(path.join(dir, "memory.json"));
    assert.equal(hits.length, 1);
    assert.match(hits[0]!.record.content, /UTC timestamps/);
    assert.ok(
      logs.some((line) =>
        line.includes("recalled (1): Prefers concise bullet summaries and UTC timestamps."),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
