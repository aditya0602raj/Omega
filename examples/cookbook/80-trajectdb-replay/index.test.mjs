// Keyless test for cookbook 80. Run: node --test examples/cookbook/80-trajectdb-replay/index.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runTrajectDBReplayDemo } from "./index.mjs";

test("TrajectDB records hash-chained steps, forks at step 3 with 0 prefix replays, and scrubs PII in evals", async () => {
  const r = await runTrajectDBReplayDemo();
  assert.equal(r.schemaVersion, r.expectedSchemaVersion);
  assert.equal(r.recordedSteps, 5);
  assert.equal(r.baseIntegrityValid, true);
  assert.equal(r.skippedPrefixSteps, 3);
  assert.equal(r.replayedPrefixSteps, 0);
  assert.deepEqual(r.visitedSteps, [3, 4]);
  assert.equal(r.counterfactualOk, true);
  assert.ok(Math.abs(r.causalLift - 1) < 1e-5);
  assert.ok(r.vcrHits >= 1);
  assert.equal(r.forkIntegrityValid, true);
  assert.equal(r.evalSchemaVersion, r.expectedEvalSchemaVersion);
  assert.ok(r.piiRedactionCount >= 2);
  assert.equal(r.emailScrubbed, true);
});

test("node examples/cookbook/80-trajectdb-replay/index.mjs prints deterministic summary", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /trajectdb schema: omega\.trajectdb\.v1 \| recorded steps: 5 \| chain valid: true/);
  assert.match(run.stdout, /skippedPrefix=3 \| replayedPrefix=0 \| visited=\[3,4\] \| ok=true \| causalLift=\+1\.00/);
  assert.match(run.stdout, /emailScrubbed=true/);
});
