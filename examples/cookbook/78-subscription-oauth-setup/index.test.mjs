// Keyless test for cookbook 78. Run: node --test examples/cookbook/78-subscription-oauth-setup/index.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runSubscriptionOAuthSetupDemo } from "./index.mjs";

test("OAuth fails closed without terms acknowledgment and API-key login stores 0600 redacted credentials", () => {
  const r = runSubscriptionOAuthSetupDemo();
  assert.equal(r.initialExit, 0);
  assert.equal(r.initialHasAnthropic, false);
  assert.notEqual(r.oauthGateExit, 0);
  assert.equal(r.oauthGateMentionsTerms, true);
  assert.equal(r.storeExit, 0);
  assert.equal(r.connectFileMode, "0600");
  assert.equal(r.statusShowsAnthropic, true);
  assert.equal(r.rawSecretLeaked, false);
  assert.equal(r.logoutExit, 0);
  assert.equal(r.afterLogoutExit, 0);
  assert.equal(r.afterLogoutHasAnthropic, false);
});

test("node examples/cookbook/78-subscription-oauth-setup/index.mjs prints deterministic summary", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./index.mjs", import.meta.url))], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /terms-gated=true/);
  assert.match(run.stdout, /connect\.json mode=0600 \| raw secret leaked=false/);
  assert.match(run.stdout, /logout exit=0 \| anthropic credential remaining=false/);
});
