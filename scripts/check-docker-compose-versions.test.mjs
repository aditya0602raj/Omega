import assert from "node:assert/strict";
import test from "node:test";
import {
  checkDockerComposeVersions,
  checkReadmeVersions,
  checkRepoDockerComposeVersions
} from "./check-docker-compose-versions.mjs";

test("repository docker-compose.yml, docker-compose.build.yml, .env.example, and release Dockerfiles match policy", () => {
  const errors = checkRepoDockerComposeVersions();
  assert.deepEqual(errors, [], errors.join("\n"));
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
    "    image: ghcr.io/future-agi/omega-computer:${OMEGA_VERSION:-1.0.1}"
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
    "    image: omega-computer:dev"
  ].join("\n");

  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText: baseCompose,
    buildComposeText: buildCompose,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.0\n",
    dockerfiles: {
      Dockerfile: "ARG OMEGA_VERSION=1.0.1\n",
      "docker/agent-server.Dockerfile": "ARG OMEGA_VERSION=1.0.0\n"
    }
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
    "    image: omega-computer:dev"
  ].join("\n");

  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText: "",
    buildComposeText: buildCompose,
    envExampleText: "",
    dockerfiles: {}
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
    "tau2-bench v1.0.0 is a benchmark version, not ours"
  ].join("\n");

  const errors = checkReadmeVersions("1.0.1", readme);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors[0], /README\.md:1 pins omega-server:1\.0\.0, expected omega-server:1\.0\.1/);
  assert.match(errors[1], /README\.md:2 says GA `v1\.0\.0`, expected `v1\.0\.1`/);

  assert.deepEqual(
    checkReadmeVersions("1.0.1", readme.replaceAll("1.0.0", "1.0.1")),
    []
  );
});

test("the README check is part of the repository version check", () => {
  const errors = checkDockerComposeVersions({
    version: "1.0.2",
    composeText: "",
    envExampleText: "",
    dockerfiles: {},
    readmeText: "docker pull ghcr.io/future-agi/omega-server:1.0.1\n"
  });
  assert.ok(errors.some((e) => /README\.md:1 pins omega-server:1\.0\.1/.test(e)), errors.join("\n"));
});
