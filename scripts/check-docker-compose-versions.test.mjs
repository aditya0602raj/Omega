import assert from "node:assert/strict";
import test from "node:test";
import {
  checkDockerComposeVersions,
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
