// Keyless test for cookbook 77. Run: node --test examples/cookbook/77-dreaming-rollback/index.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runDreamingRollbackDemo } from "./index.mjs";

test("Dreaming runs 4 consolidation phases and rolls back byte-exact to pre-dream SHA-256", async () => {
  const r = await runDreamingRollbackDemo();
  assert.equal(r.protocol, r.expectedProtocol);
  assert.equal(r.status, "applied");
  assert.equal(r.reversible, true);
  assert.equal(r.phases, 4);
  assert.equal(r.beforeCount, 5);
  assert.equal(r.decayedEvicted, 1);
  assert.equal(r.expiredPurged, 1);
  assert.equal(r.stateChangedDuringDream, true);
  assert.equal(r.rollbackRestored, true);
  assert.equal(r.rollbackByteExact, true);
  assert.equal(r.shaMatchesPreDream, true);
  assert.equal(r.restoredCount, 5);
});

test("node examples/cookbook/77-dreaming-rollback/index.mjs prints deterministic summary", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^dream protocol: omega-memory-dreaming\/v1 \| status: applied \| phases: 4 \| reversible: true$/m);
  assert.match(run.stdout, /^rollback restored: true \| byteExact: true \| shaMatchesPreDream: true \| records restored: 5$/m);
});
