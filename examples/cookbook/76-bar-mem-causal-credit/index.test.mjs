// Keyless test for cookbook 76. Run: node --test examples/cookbook/76-bar-mem-causal-credit/index.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runBarMemCausalCredit } from "./index.mjs";

test("BAR-Mem resolves multi-hop facts and causal credit quarantines poisoned memory with rollback", async () => {
  const result = await runBarMemCausalCredit();
  assert.equal(result.multiHopSteps, 2);
  assert.match(result.resolvedText, /Veridian Studio/);
  assert.match(result.resolvedText, /Zurich/);
  assert.ok(result.helpfulEstimate.tauHat > 0.3, `expected positive tau_hat, got ${result.helpfulEstimate.tauHat}`);
  assert.ok(result.poisonEstimate.tauHat < -0.5, `expected negative tau_hat, got ${result.poisonEstimate.tauHat}`);
  assert.deepEqual(result.quarantinedIds, ["mem_policy"]);
  assert.deepEqual(result.eligibleAfter, ["mem_helpful"]);
  assert.equal(result.rollbackRestored, true);
  assert.match(result.restoredContent, /Always verify artifact SHA-256 checksums/);
});

test("node examples/cookbook/76-bar-mem-causal-credit/index.mjs prints deterministic summary", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^barmem hops: 2 \| Step 2 \(final answer\): Veridian Studio \| headquarters — current: Zurich \(newest; \[mem\]\)$/m);
  assert.match(run.stdout, /quarantined: mem_policy/);
  assert.match(run.stdout, /rollback restored ancestor: true/);
});
