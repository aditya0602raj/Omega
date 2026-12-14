#!/usr/bin/env node
/**
 * Verifies that every published GHCR image tag in docker-compose.yml,
 * .env.example, and the release Dockerfiles stays aligned with root
 * package.json version (and that omega-sandbox defaults via OMEGA_VERSION).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const ENV_TEMPLATE_FILE = ".env.example";

const RELEASE_DOCKERFILES = [
  "Dockerfile",
  "docker/agent-server.Dockerfile",
  "docker/studio.Dockerfile",
  "docker/computer-use/Dockerfile"
];

/**
 * @param {{
 *   version: string,
 *   composeText: string,
 *   envExampleText: string,
 *   dockerfiles: Record<string, string>
 * }} input
 * @returns {string[]}
 */
export function checkDockerComposeVersions({ version, composeText, envExampleText, dockerfiles }) {
  const errors = [];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    errors.push(`Invalid package.json version: ${version}`);
    return errors;
  }

  const ghcrImages = [];
  const composeLines = composeText.split(/\r?\n/u);
  for (let i = 0; i < composeLines.length; i += 1) {
    const match = composeLines[i].match(/^\s*image:\s*(.+?)\s*$/);
    if (!match) continue;
    const raw = match[1].replace(/^["']|["']$/g, "");
    if (!raw.includes("ghcr.io/future-agi/omega-")) continue;
    ghcrImages.push({ line: i + 1, value: raw });

    const expectedDefault = `\${OMEGA_VERSION:-${version}}`;
    if (!raw.includes(expectedDefault)) {
      errors.push(
        `docker-compose.yml:${i + 1} image "${raw}" must default to ${expectedDefault} (matching package.json ${version})`
      );
    }
  }

  if (ghcrImages.length < 5) {
    errors.push(
      `Expected at least 5 ghcr.io/future-agi/omega-* image entries in docker-compose.yml, found ${ghcrImages.length}`
    );
  }

  const envSandboxLine = envExampleText
    .split(/\r?\n/u)
    .find((line) => /^\s*OMEGA_SANDBOX_IMAGE=/.test(line));
  const expectedEnvSandbox = `OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:${version}`;
  if (!envSandboxLine) {
    errors.push(`.env.example is missing ${expectedEnvSandbox}`);
  } else if (envSandboxLine.trim() !== expectedEnvSandbox) {
    errors.push(
      `.env.example has "${envSandboxLine.trim()}", expected "${expectedEnvSandbox}"`
    );
  }

  for (const [relPath, content] of Object.entries(dockerfiles)) {
    const match = content.match(/^ARG\s+OMEGA_VERSION=(.+)$/m);
    if (!match) {
      errors.push(`${relPath} is missing ARG OMEGA_VERSION=${version}`);
    } else if (match[1].trim() !== version) {
      errors.push(
        `${relPath} declares ARG OMEGA_VERSION=${match[1].trim()}, expected ${version}`
      );
    }
  }

  return errors;
}

export function checkRepoDockerComposeVersions(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const composeText = readFileSync(join(root, "docker-compose.yml"), "utf8");
  const envExampleText = readFileSync(join(root, ENV_TEMPLATE_FILE), "utf8");
  const dockerfiles = Object.fromEntries(
    RELEASE_DOCKERFILES.map((rel) => [rel, readFileSync(join(root, rel), "utf8")])
  );
  return checkDockerComposeVersions({
    version: pkg.version,
    composeText,
    envExampleText,
    dockerfiles
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkRepoDockerComposeVersions();
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exit(1);
  }
  console.log("docker-compose image versions match package.json");
}
