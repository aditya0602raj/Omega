import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkDockerComposeVersions,
  checkReadmeVersions,
  checkRepoDockerComposeVersions,
  resolveDockerComposeVersion,
} from "./check-docker-compose-versions.mjs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = join(REPO_ROOT, "scripts", "check-docker-compose-versions.mjs");
const REPO_VERSION = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version;

test("repository docker-compose.yml, docker-compose.build.yml, .env.example, and release Dockerfiles match policy", () => {
  const errors = checkRepoDockerComposeVersions(REPO_ROOT, { env: {} });
  assert.deepEqual(errors, [], errors.join("\n"));
});

test("resolveDockerComposeVersion resolves git tags on tag builds and falls back to package.json otherwise", () => {
  const fromBranch = resolveDockerComposeVersion({
    root: REPO_ROOT,
    env: { GITHUB_REF: "refs/heads/main" },
  });
  assert.deepEqual(fromBranch, {
    version: REPO_VERSION,
    fallbackVersion: REPO_VERSION,
    source: "package.json",
  });

  const fromTagRef = resolveDockerComposeVersion({
    root: REPO_ROOT,
    env: { GITHUB_REF: "refs/tags/v1.4.2" },
  });
  assert.deepEqual(fromTagRef, {
    version: "1.4.2",
    fallbackVersion: REPO_VERSION,
    source: "tag",
  });

  const fromRefType = resolveDockerComposeVersion({
    root: REPO_ROOT,
    env: { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.4.2" },
  });
  assert.deepEqual(fromRefType, {
    version: "1.4.2",
    fallbackVersion: REPO_VERSION,
    source: "tag",
  });

  const fromExplicitTag = resolveDockerComposeVersion({
    root: REPO_ROOT,
    env: { GITHUB_REF: "refs/heads/main" },
    tag: "v1.5.0-rc.1",
  });
  assert.deepEqual(fromExplicitTag, {
    version: "1.5.0-rc.1",
    fallbackVersion: REPO_VERSION,
    source: "tag",
  });

  assert.throws(
    () => resolveDockerComposeVersion({ root: REPO_ROOT, tag: "not-semver" }),
    /Invalid tag/,
  );
});

test("resolveDockerComposeVersion detects detached v* git tag checkouts when GITHUB_REF is unset", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omega-compose-tag-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.0.1" }) + "\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["add", "package.json"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  execFileSync("git", ["tag", "v1.4.2"], { cwd: dir });

  assert.equal(resolveDockerComposeVersion({ root: dir, env: {} }).source, "package.json");

  execFileSync("git", ["checkout", "-q", "--detach", "v1.4.2"], { cwd: dir });
  assert.deepEqual(resolveDockerComposeVersion({ root: dir, env: {} }), {
    version: "1.4.2",
    fallbackVersion: "1.0.1",
    source: "tag",
  });
});

test("tag build accepts parameterized OMEGA_VERSION defaults matching package.json and rejects unparameterized or stale tags", () => {
  const composeParameterized = [
    "services:",
    "  omega-server:",
    "    image: ghcr.io/future-agi/omega-server:${OMEGA_VERSION:-1.0.1}",
    "  omega-studio:",
    "    image: ghcr.io/future-agi/omega-studio:${OMEGA_VERSION:-1.0.1}",
    "  omega-cli:",
    "    image: ghcr.io/future-agi/omega-cli:${OMEGA_VERSION:-1.0.1}",
    "  omega-sandbox:",
    "    image: ${OMEGA_SANDBOX_IMAGE:-ghcr.io/future-agi/omega-sandbox:${OMEGA_VERSION:-1.0.1}}",
    "  omega-computer-use:",
    "    image: ghcr.io/future-agi/omega-computer:${OMEGA_VERSION:-1.0.1}",
  ].join("\n");

  const ok = checkDockerComposeVersions({
    version: "1.4.2",
    fallbackVersion: "1.0.1",
    composeText: composeParameterized,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.1\n",
    dockerfiles: { Dockerfile: "ARG OMEGA_VERSION=1.0.1\n" },
    readmeText: "docker pull ghcr.io/future-agi/omega-server:1.0.1\n",
  });
  assert.deepEqual(ok, [], ok.join("\n"));

  const unparameterized = composeParameterized.replace(
    "omega-server:${OMEGA_VERSION:-1.0.1}",
    "omega-server:1.0.1",
  );
  const unparamErrors = checkDockerComposeVersions({
    version: "1.4.2",
    fallbackVersion: "1.0.1",
    composeText: unparameterized,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.1\n",
    dockerfiles: { Dockerfile: "ARG OMEGA_VERSION=1.0.1\n" },
  });
  assert.equal(unparamErrors.length, 1, unparamErrors.join("\n"));
  assert.match(
    unparamErrors[0],
    /omega-server:1\.0\.1.*must default to \$\{OMEGA_VERSION:-1\.4\.2\}/,
  );

  const staleErrors = checkDockerComposeVersions({
    version: "1.4.2",
    fallbackVersion: "1.0.1",
    composeText: composeParameterized.replace(
      "omega-cli:${OMEGA_VERSION:-1.0.1}",
      "omega-cli:${OMEGA_VERSION:-1.0.0}",
    ),
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.0\n",
    dockerfiles: { Dockerfile: "ARG OMEGA_VERSION=1.0.0\n" },
    readmeText: "docker pull ghcr.io/future-agi/omega-server:1.0.0\n",
  });
  assert.equal(staleErrors.length, 4, staleErrors.join("\n"));
});

test("CLI --print-version and repo validation honor GITHUB_REF tag builds", () => {
  const tagOut = execFileSync(process.execPath, [SCRIPT, "--print-version"], {
    cwd: REPO_ROOT,
    env: { ...process.env, GITHUB_REF: "refs/tags/v1.4.2" },
    encoding: "utf8",
  }).trim();
  assert.equal(tagOut, "1.4.2");

  const branchOut = execFileSync(process.execPath, [SCRIPT, "--print-version"], {
    cwd: REPO_ROOT,
    env: { ...process.env, GITHUB_REF: "refs/heads/main" },
    encoding: "utf8",
  }).trim();
  assert.equal(branchOut, REPO_VERSION);

  const checkOut = execFileSync(process.execPath, [SCRIPT], {
    cwd: REPO_ROOT,
    env: { ...process.env, GITHUB_REF: "refs/tags/v1.4.2" },
    encoding: "utf8",
  });
  assert.match(checkOut, /tag 1\.4\.2/);
});

test("docker-publish.yml resolves VERSION via check-docker-compose-versions.mjs and overrides OMEGA_VERSION", () => {
  const workflow = readFileSync(
    join(REPO_ROOT, ".github", "workflows", "docker-publish.yml"),
    "utf8",
  );
  assert.match(
    workflow,
    /VERSION=\$\(node scripts\/check-docker-compose-versions\.mjs --print-version\)/,
  );
  assert.doesNotMatch(workflow, /VERSION=\$\(node -p 'require\("\.\/package\.json"\)\.version'\)/);
  assert.match(
    workflow,
    /OMEGA_VERSION="\$VERSION" OMEGA_SANDBOX_IMAGE="" docker compose --profile cli --profile sandbox --profile computer-use config --images "\$service"/,
  );
});

test("rejects stale image tags, inline build blocks in base compose, and non-:dev build overrides", () => {
  const baseCompose = [
    "services:",
    "  omega-server:",
    "    build:",
    "      context: .",
    "    image: ghcr.io/future-agi/omega-server:${OMEGA_VERSION:-1.0.1}",
    "  omega-studio:",
    "    image: ghcr.io/future-agi/omega-studio:${OMEGA_VERSION:-1.0.1}",
    "  omega-cli:",
    "    image: ghcr.io/future-agi/omega-cli:${OMEGA_VERSION:-1.0.0}",
    "  omega-sandbox:",
    "    image: ${OMEGA_SANDBOX_IMAGE:-ghcr.io/future-agi/omega-sandbox:1.0.0}",
    "  omega-computer-use:",
    "    image: ghcr.io/future-agi/omega-computer:${OMEGA_VERSION:-1.0.1}",
  ].join("\n");

  const buildCompose = [
    "services:",
    "  omega-server:",
    "    build: .",
    "    image: ghcr.io/future-agi/omega-server:1.0.1",
    "  omega-studio:",
    "    build: .",
    "    image: omega-studio:dev",
    "  omega-cli:",
    "    build: .",
    "    image: omega-cli:dev",
    "  omega-sandbox:",
    "    build: .",
    "    image: omega-sandbox:dev",
    "  omega-computer-use:",
    "    build: .",
    "    image: omega-computer:dev",
  ].join("\n");

  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText: baseCompose,
    buildComposeText: buildCompose,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.0\n",
    dockerfiles: {
      Dockerfile: "ARG OMEGA_VERSION=1.0.1\n",
      "docker/agent-server.Dockerfile": "ARG OMEGA_VERSION=1.0.0\n",
    },
  });

  assert.equal(errors.length, 6, errors.join("\n"));
  assert.match(errors[0], /omega-cli/);
  assert.match(errors[1], /omega-sandbox/);
  assert.match(errors[2], /must not declare build:/);
  assert.match(errors[3], /:dev/);
  assert.match(errors[4], /\.env\.example/);
  assert.match(errors[5], /agent-server\.Dockerfile/);
});

test("rejects a :dev build override tagged for the GHCR registry", () => {
  const buildCompose = [
    "services:",
    "  omega-server:",
    "    build: .",
    "    image: ghcr.io/future-agi/omega-server:dev",
    "  omega-studio:",
    "    build: .",
    "    image: GHCR.IO:443/future-agi/omega-studio:dev",
    "  omega-cli:",
    "    build: .",
    "    image: omega-cli:dev",
    "  omega-sandbox:",
    "    build: .",
    "    image: localhost:5000/omega-sandbox:dev",
    "  omega-computer-use:",
    "    build: .",
    "    image: omega-computer:dev",
  ].join("\n");

  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText: "",
    buildComposeText: buildCompose,
    envExampleText: "",
    dockerfiles: {},
  }).filter((e) => e.startsWith("docker-compose.build.yml"));

  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors[0], /"omega-server" must tag local builds as :dev/);
  assert.match(errors[1], /"omega-studio" must tag local builds as :dev/);
});

test("rejects a README that still pins or announces the previous release", () => {
  const readme = [
    "docker pull ghcr.io/future-agi/omega-server:1.0.0   # ghcr.io/future-agi/omega-*",
    "> **Live GA `v1.0.0` channels:** images on `ghcr.io/future-agi/omega-*`",
    "uses the prebuilt GA `v1.0.1` images",
    "image: ghcr.io/future-agi/omega-studio:${OMEGA_VERSION:-1.0.1}",
    "tau2-bench v1.0.0 is a benchmark version, not ours",
  ].join("\n");

  const errors = checkReadmeVersions("1.0.1", readme);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors[0], /README\.md:1 pins omega-server:1\.0\.0, expected omega-server:1\.0\.1/);
  assert.match(errors[1], /README\.md:2 says GA `v1\.0\.0`, expected `v1\.0\.1`/);

  assert.deepEqual(checkReadmeVersions("1.0.1", readme.replaceAll("1.0.0", "1.0.1")), []);
});

test("the README check is part of the repository version check", () => {
  const errors = checkDockerComposeVersions({
    version: "1.0.2",
    composeText: "",
    envExampleText: "",
    dockerfiles: {},
    readmeText: "docker pull ghcr.io/future-agi/omega-server:1.0.1\n",
  });
  assert.ok(
    errors.some((e) => /README\.md:1 pins omega-server:1\.0\.1/.test(e)),
    errors.join("\n"),
  );
});

test("rejects a README that overrides OMEGA_VERSION on a single docker compose command", () => {
  const readme = [
    "cp .env.example .env",
    "OMEGA_VERSION=latest docker compose up -d --wait",
    "OMEGA_VERSION=1.0.0 docker compose --profile cli run --rm omega-cli help"
  ].join("\n");

  const errors = checkReadmeVersions("1.0.1", readme);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors[0], /README\.md:2 overrides OMEGA_VERSION=latest/);
  assert.match(errors[1], /README\.md:3 overrides OMEGA_VERSION=1\.0\.0/);

  assert.deepEqual(
    checkReadmeVersions("1.0.1", "cp .env.example .env\ndocker compose up -d --wait\n"),
    []
  );
});
