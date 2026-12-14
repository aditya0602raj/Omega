#!/usr/bin/env node
/**
 * Verifies that every published GHCR image tag in docker-compose.yml,
 * .env.example, and the release Dockerfiles stays aligned with root
 * package.json version (and that omega-sandbox defaults via OMEGA_VERSION).
 * README.md is checked too: its pinned `ghcr.io/future-agi/omega-*:<version>`
 * pulls and its "GA `v<version>`" lines must name the package.json version, so
 * a release bump cannot be tagged with a README that still names the old one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const ENV_TEMPLATE_FILE = ".env.example";

const README_FILE = "README.md";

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
 *   dockerfiles: Record<string, string>,
 *   readmeText?: string
 * }} input
 * @returns {string[]}
 */
export function checkDockerComposeVersions({
  version,
  composeText,
  envExampleText,
  dockerfiles,
  readmeText
}) {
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

  if (readmeText !== undefined) {
    errors.push(...checkReadmeVersions(version, readmeText));
  }

  return errors;
}

/**
 * Every pinned GHCR image tag and every "GA `v<version>`" claim in the README
 * must name the package.json version.
 * @param {string} version
 * @param {string} readmeText
 * @returns {string[]}
 */
export function checkReadmeVersions(version, readmeText) {
  const errors = [];
  const lines = readmeText.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    for (const match of lines[i].matchAll(
      /ghcr\.io\/future-agi\/(omega-[a-z0-9-]+):(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gu
    )) {
      if (match[2] !== version) {
        errors.push(
          `${README_FILE}:${i + 1} pins ${match[1]}:${match[2]}, expected ${match[1]}:${version} (package.json)`
        );
      }
    }
    for (const match of lines[i].matchAll(/\bGA `v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`/gu)) {
      if (match[1] !== version) {
        errors.push(
          `${README_FILE}:${i + 1} says GA \`v${match[1]}\`, expected \`v${version}\` (package.json)`
        );
      }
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
  const readmeText = readFileSync(join(root, README_FILE), "utf8");
  return checkDockerComposeVersions({
    version: pkg.version,
    composeText,
    envExampleText,
    dockerfiles,
    readmeText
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
  console.log("docker-compose, Dockerfile and README image versions match package.json");
}
