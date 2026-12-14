// The hosted-deploy docs must name the expected hosted origin without stating it as confirmed (it is pending, see
// PLATFORM_FA_BASE_DEFAULT in packages/cli/src/deploy-platform.ts), and the deploy quickstart must say where an
// omega-deploy/1 control plane comes from. These pages are the source that the docs site sync copies, so the text has
// to live here or the next sync drops it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const managed = read("docs/public-docs/deploy/managed-offering.md");
const quickstart = read("docs/public-docs/deploy/quickstart.md");

test("deploy docs: managed-offering names the expected hosted origin as unconfirmed", () => {
  assert.ok(managed.includes("For the hosted Future AGI platform, the origin is expected to be `https://app.futureagi.com`, but that is not confirmed yet"));
  assert.ok(!managed.includes("set `OMEGA_PLATFORM_FA_URL=https://app.futureagi.com`"));
  assert.ok(managed.includes("web app (the address you sign in at), not its API origin"));
});

test("deploy docs: the quickstart says where an omega-deploy/1 control plane comes from", () => {
  const line = quickstart.split("\n").find((l) => l.startsWith("- A control plane that speaks `omega-deploy/1`"));
  assert.ok(line, "the control-plane prerequisite exists");
  assert.ok(line.includes("(self-hosting.md)"));
  assert.ok(line.includes("OMEGA_WORKSPACE_DEPLOYMENTS"));
  assert.ok(line.includes("(deployment-operations.md)"));
  assert.ok(line.includes("omega deploy --local-docker"));
  assert.ok(line.includes("(managed-offering.md)"));
});
