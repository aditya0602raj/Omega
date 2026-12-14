import assert from "node:assert/strict";
import test from "node:test";
import {
  checkDockerComposeVersions,
  checkReadmeVersions,
  checkRepoDockerComposeVersions
} from "./check-docker-compose-versions.mjs";

test("repository docker-compose.yml, .env.example, and release Dockerfiles match package.json version", () => {
  const errors = checkRepoDockerComposeVersions();
  assert.deepEqual(errors, [], errors.join("\n"));
});

test("rejects stale image tags and hardcoded sandbox tags in docker-compose.yml", () => {
  const baseCompose = [
    "services:",
    "  omega-server:",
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

  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText: baseCompose,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.0\n",
    dockerfiles: {
      Dockerfile: "ARG OMEGA_VERSION=1.0.1\n",
      "docker/agent-server.Dockerfile": "ARG OMEGA_VERSION=1.0.0\n"
    }
  });

  assert.equal(errors.length, 4, errors.join("\n"));
  assert.match(errors[0], /omega-cli/);
  assert.match(errors[1], /omega-sandbox/);
  assert.match(errors[2], /\.env\.example/);
  assert.match(errors[3], /agent-server\.Dockerfile/);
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
