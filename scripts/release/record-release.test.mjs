import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "./coordinates.mjs";
import { recordRelease } from "./record-release.mjs";

const DIST_TEMPLATE = JSON.parse(
  readFileSync(path.join(REPO_ROOT, "release/distribution.json"), "utf8"),
);

function writeFile(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

test("recordRelease stamps 1.x version across manifests, containers, clients, version policy, receipts, and shipped changesets", () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-record-release-"));
  try {
    writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "omega-workspace", version: "1.0.1" }, null, 2),
    );
    writeFile(
      path.join(root, "packages/core/package.json"),
      JSON.stringify({ name: "@omega/core", version: "1.0.1" }, null, 2),
    );
    writeFile(
      path.join(root, "packages/cli/package.json"),
      JSON.stringify({ name: "@omega/cli", version: "1.0.1" }, null, 2),
    );
    writeFile(path.join(root, "Dockerfile"), "FROM node:22\nARG OMEGA_VERSION=1.0.1\n");
    writeFile(path.join(root, "docker/agent-server.Dockerfile"), "ARG OMEGA_VERSION=1.0.1\n");
    writeFile(path.join(root, "docker/studio.Dockerfile"), "ARG OMEGA_VERSION=1.0.1\n");
    writeFile(path.join(root, "docker/sandbox.Dockerfile"), "ARG OMEGA_VERSION=1.0.1\n");
    writeFile(path.join(root, "docker/computer-use/Dockerfile"), "ARG OMEGA_VERSION=1.0.1\n");
    writeFile(
      path.join(root, "docker-compose.yml"),
      "services:\n  omega-server:\n    image: ghcr.io/future-agi/omega-server:${OMEGA_VERSION:-1.0.1}\n",
    );
    writeFile(
      path.join(root, ".env.example"),
      "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.1\n",
    );
    writeFile(
      path.join(root, "README.md"),
      "docker pull ghcr.io/future-agi/omega-server:1.0.1\n> **Live GA `v1.0.1` channels:**\nuses prebuilt GA v1.0.1 images\ntau2-bench v1.0.1 stays untouched\n",
    );
    writeFile(
      path.join(root, "sdks/python/omega_client/pyproject.toml"),
      '[project]\nname = "omega-client"\nversion = "1.0.1"\n',
    );
    writeFile(
      path.join(root, "sdks/python/omega_client/src/omega_client/_telemetry.py"),
      'SDK_VERSION = "1.0.1"\n',
    );
    writeFile(
      path.join(root, "release/distribution.json"),
      JSON.stringify(
        {
          ...DIST_TEMPLATE,
          ship: { cli: "@omega/cli", libraries: ["@omega/core"] },
        },
        null,
        2,
      ),
    );
    writeFile(
      path.join(root, "release/version-policy.json"),
      JSON.stringify(
        { releases: [{ version: "1.0.1", date: "2026-12-11", commit: "a".repeat(40) }] },
        null,
        2,
      ),
    );
    writeFile(
      path.join(root, ".changeset/shipped.md"),
      '---\n"@omega/core": minor\n---\n\nShipped feature.\n',
    );

    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-q", "-m", "release snapshot"], { cwd: root });
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();

    // Add a pending post-release changeset that should NOT be removed.
    writeFile(
      path.join(root, ".changeset/pending.md"),
      '---\n"@omega/core": patch\n---\n\nUnshipped fix.\n',
    );

    const receiptsByPackage = new Map([
      [
        "@future-agi/omega",
        {
          publishedAt: "2026-12-15T06:04:38.083Z",
          integrity: "sha512-abc",
          shasum: "1".repeat(40),
          tarball: "https://registry.npmjs.org/@future-agi/omega/-/omega-1.3.0.tgz",
          attestation: { status: "provenance", predicateType: "https://slsa.dev/provenance/v1" },
        },
      ],
      [
        "@future-agi/omega-core",
        {
          publishedAt: "2026-12-15T05:53:42.468Z",
          integrity: "sha512-def",
          shasum: "2".repeat(40),
          tarball: "https://registry.npmjs.org/@future-agi/omega-core/-/omega-core-1.3.0.tgz",
          attestation: { status: "provenance", predicateType: "https://slsa.dev/provenance/v1" },
        },
      ],
    ]);

    const result = recordRelease({
      root,
      version: "1.3.0",
      date: "2026-12-15",
      commit,
      receiptsByPackage,
    });
    assert.equal(result.version, "1.3.0");
    assert.deepEqual(result.prunedChangesets, [".changeset/shipped.md"]);
    assert.equal(result.receiptCount, 2);

    assert.equal(
      JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version,
      "1.3.0",
    );
    assert.equal(
      JSON.parse(readFileSync(path.join(root, "packages/core/package.json"), "utf8")).version,
      "1.3.0",
    );
    assert.match(readFileSync(path.join(root, "README.md"), "utf8"), /omega-server:1\.3\.0/);
    assert.match(readFileSync(path.join(root, "README.md"), "utf8"), /tau2-bench v1\.0\.1/);
    assert.equal(existsSync(path.join(root, ".changeset/shipped.md")), false);
    assert.equal(existsSync(path.join(root, ".changeset/pending.md")), true);

    const policy = JSON.parse(readFileSync(path.join(root, "release/version-policy.json"), "utf8"));
    assert.deepEqual(policy.releases.at(-1), { version: "1.3.0", date: "2026-12-15", commit });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordRelease refuses non-1.x versions so Omega stays on 1.x", () => {
  assert.throws(
    () =>
      recordRelease({
        root: tmpdir(),
        version: "2.0.0",
        date: "2026-12-15",
        commit: "b".repeat(40),
      }),
    /must stay on 1\.x/,
  );
});
