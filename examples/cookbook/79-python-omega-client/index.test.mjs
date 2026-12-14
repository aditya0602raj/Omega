// Keyless test for cookbook 79. Run: node --test examples/cookbook/79-python-omega-client/index.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runPythonClientDemo } from "./index.mjs";

test("Python omega-client connects over loopback, persists thread state, and masks 401 tokens", async () => {
  const r = await runPythonClientDemo();
  assert.equal(r.entryId, "support");
  assert.equal(r.threadId, "thr_demo_1");
  assert.deepEqual(r.firstOutput, { reply: "Saved color=cobalt." });
  assert.deepEqual(r.secondOutput, { reply: "color is cobalt." });
  assert.deepEqual(r.stateValues, { color: "cobalt" });
  assert.equal(r.tokenMaskedOnError, true);
});

test("node examples/cookbook/79-python-omega-client/index.mjs prints deterministic summary", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^python omega-client entry=support \| thread=thr_demo_1$/m);
  assert.match(run.stdout, /^turn 1: Saved color=cobalt\.$/m);
  assert.match(run.stdout, /^turn 2: color is cobalt\. \| state=\{"color":"cobalt"\}$/m);
  assert.match(run.stdout, /^bearer token redacted on 401 error: true$/m);
});
