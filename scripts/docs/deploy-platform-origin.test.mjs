// The hosted-deploy docs must give a reader the exact origin to set, and the deploy quickstart must say where an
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

test("deploy docs: managed-offering names the exact hosted origin to copy", () => {
  assert.ok(managed.includes("For the hosted Future AGI platform, set `OMEGA_PLATFORM_FA_URL=https://app.futureagi.com`."));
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
