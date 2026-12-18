#!/usr/bin/env node
/**
 * Verifies that every published GHCR image tag in docker-compose.yml,
 * .env.example, and the release Dockerfiles stays aligned with the active
 * release version (git tag on tag builds, otherwise root package.json), that
 * published GHCR services in docker-compose.yml parameterize OMEGA_VERSION
 * without inline build: blocks, and that docker-compose.build.yml overrides
 * them with :dev tags rather than release tags.
 * README.md is checked too: its pinned `ghcr.io/future-agi/omega-*:<version>`
 * pulls and its "GA `v<version>`" lines must name the active/committed version,
 * so a release bump cannot be tagged with a README that still names an old one.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const ENV_TEMPLATE_FILE = ".env.example";
const BUILD_COMPOSE_FILE = "docker-compose.build.yml";
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

const PUBLISHED_COMPOSE_SERVICES = [
  "omega-server",
  "omega-studio",
  "omega-cli",
  "omega-sandbox",
  "omega-computer-use",
];

const README_FILE = "README.md";

const RELEASE_DOCKERFILES = [
  "Dockerfile",
  "docker/agent-server.Dockerfile",
  "docker/studio.Dockerfile",
  "docker/computer-use/Dockerfile",
  "docker/sandbox.Dockerfile",
];

function stripTagPrefix(raw) {
  return String(raw)
    .trim()
    .replace(/^refs\/tags\//u, "")
    .replace(/^v/u, "");
}

function detectDetachedGitTag(root) {
  try {
    execFileSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root, stdio: "ignore" });
    return null;
  } catch {
    // Detached HEAD: check for exact semver v* tag pointing at HEAD.
  }
  try {
    const out = execFileSync(
      "git",
      ["tag", "--points-at", "HEAD", "--list", "v*", "--sort=-v:refname"],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    for (const line of out.split(/\r?\n/u)) {
      const candidate = line.trim();
      if (!candidate) continue;
      const version = stripTagPrefix(candidate);
      if (SEMVER_RE.test(version)) return version;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves the target release version and committed package.json fallback version.
 * On tag builds (explicit --tag, GITHUB_REF=refs/tags/v*, GITHUB_REF_TYPE=tag,
 * or detached git checkout of a v* tag), the tag version takes precedence while
 * keeping package.json version as the committed fallback for parameterized defaults.
 * @param {{
 *   root?: string,
 *   env?: NodeJS.ProcessEnv,
 *   tag?: string,
 *   version?: string
 * }} [options]
 * @returns {{ version: string, fallbackVersion: string, source: "cli" | "tag" | "package.json" }}
 */
export function resolveDockerComposeVersion({ root = ROOT, env = process.env, tag, version } = {}) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const fallbackVersion = String(pkg.version ?? "");

  if (version !== undefined) {
    const normalized = String(version).trim();
    if (!SEMVER_RE.test(normalized)) {
      throw new Error(`Invalid version "${version}"`);
    }
    return { version: normalized, fallbackVersion, source: "cli" };
  }

  if (tag !== undefined) {
    const normalized = stripTagPrefix(tag);
    if (!SEMVER_RE.test(normalized)) {
      throw new Error(`Invalid tag "${tag}"`);
    }
    return { version: normalized, fallbackVersion, source: "tag" };
  }

  const githubRef = String(env.GITHUB_REF ?? "").trim();
  if (githubRef.startsWith("refs/tags/")) {
    const refTag = githubRef.slice("refs/tags/".length);
    if (refTag.startsWith("v")) {
      return {
        version: stripTagPrefix(refTag),
        fallbackVersion,
        source: "tag",
      };
    }
  } else if (!githubRef && env.GITHUB_REF_TYPE === "tag" && env.GITHUB_REF_NAME) {
    const refName = String(env.GITHUB_REF_NAME).trim();
    if (refName.startsWith("v")) {
      return {
        version: stripTagPrefix(refName),
        fallbackVersion,
        source: "tag",
      };
    }
  } else if (!githubRef) {
    const gitTagVersion = detectDetachedGitTag(root);
    if (gitTagVersion) {
      return {
        version: gitTagVersion,
        fallbackVersion,
        source: "tag",
      };
    }
  }

  return {
    version: fallbackVersion,
    fallbackVersion,
    source: "package.json",
  };
}

function parseComposeServices(composeText) {
  const services = new Map();
  let inServices = false;
  let current = null;
  for (const rawLine of composeText.split(/\r?\n/u)) {
    if (/^\s*(?:#.*)?$/u.test(rawLine)) continue;
    if (!rawLine.startsWith(" ")) {
      inServices = /^services:\s*$/u.test(rawLine);
      current = null;
      continue;
    }
    if (!inServices) continue;
    const svcMatch = rawLine.match(/^  ([A-Za-z0-9_-]+):\s*$/u);
    if (svcMatch) {
      current = { name: svcMatch[1], hasBuild: false, image: undefined };
      services.set(current.name, current);
      continue;
    }
    if (!current) continue;
    if (/^    build:/u.test(rawLine)) {
      current.hasBuild = true;
    } else {
      const imgMatch = rawLine.match(/^    image:\s*(.+?)\s*$/u);
      if (imgMatch) {
        current.image = imgMatch[1].replace(/^["']|["']$/gu, "");
      }
    }
  }
  return services;
}

/**
 * Registry host of a Docker image reference, lower-cased and without a port, or
 * "" when the reference names no registry (Docker Hub default). As in Docker's
 * reference grammar, the first path component is a registry only when it
 * contains "." or ":" or is "localhost".
 * @param {string} image
 * @returns {string}
 */
function imageRegistryHost(image) {
  const slash = image.indexOf("/");
  if (slash === -1) return "";
  const first = image.slice(0, slash);
  if (first !== "localhost" && !/[.:]/u.test(first)) return "";
  return first.replace(/:\d+$/u, "").toLowerCase();
}

function formatExpectedVersions(versions) {
  return [...versions].join(" or ");
}

/**
 * @param {{
 *   version: string,
 *   fallbackVersion?: string,
 *   composeText: string,
 *   envExampleText: string,
 *   dockerfiles: Record<string, string>,
 *   readmeText?: string,
 *   buildComposeText?: string
 * }} input
 * @returns {string[]}
 */
export function checkDockerComposeVersions({
  version,
  fallbackVersion = version,
  composeText,
  envExampleText,
  dockerfiles,
  readmeText,
  buildComposeText,
}) {
  const errors = [];
  if (!SEMVER_RE.test(version)) {
    errors.push(`Invalid package.json version: ${version}`);
    return errors;
  }
  if (!SEMVER_RE.test(fallbackVersion)) {
    errors.push(`Invalid package.json version: ${fallbackVersion}`);
    return errors;
  }

  const acceptedVersions = new Set([version, fallbackVersion]);
  const expectedSourceLabel =
    fallbackVersion === version
      ? `package.json ${version}`
      : `tag ${version} or package.json ${fallbackVersion}`;

  const ghcrImages = [];
  const composeLines = composeText.split(/\r?\n/u);
  for (let i = 0; i < composeLines.length; i += 1) {
    const match = composeLines[i].match(/^\s*image:\s*(.+?)\s*$/u);
    if (!match) continue;
    const raw = match[1].replace(/^["']|["']$/gu, "");
    if (!raw.includes("ghcr.io/future-agi/omega-")) continue;
    ghcrImages.push({ line: i + 1, value: raw });

    const matchesDefault = [...acceptedVersions].some((candidate) =>
      raw.includes(`\${OMEGA_VERSION:-${candidate}}`),
    );
    if (!matchesDefault) {
      errors.push(
        `docker-compose.yml:${i + 1} image "${raw}" must default to \${OMEGA_VERSION:-${version}} (matching ${expectedSourceLabel})`,
      );
    }
  }

  if (ghcrImages.length < 5) {
    errors.push(
      `Expected at least 5 ghcr.io/future-agi/omega-* image entries in docker-compose.yml, found ${ghcrImages.length}`,
    );
  }

  const baseServices = parseComposeServices(composeText);
  for (const serviceName of PUBLISHED_COMPOSE_SERVICES) {
    const svc = baseServices.get(serviceName);
    if (svc?.hasBuild) {
      errors.push(
        `docker-compose.yml service "${serviceName}" must not declare build: (move local builds to docker-compose.build.yml with :dev tags so \`docker compose up --build\` does not overwrite GHCR release tags)`,
      );
    }
  }

  if (buildComposeText !== undefined) {
    const buildServices = parseComposeServices(buildComposeText);
    for (const serviceName of PUBLISHED_COMPOSE_SERVICES) {
      const svc = buildServices.get(serviceName);
      if (!svc || !svc.hasBuild) {
        errors.push(
          `docker-compose.build.yml service "${serviceName}" must declare a build: section`,
        );
      }
      if (
        !svc?.image ||
        !svc.image.endsWith(":dev") ||
        imageRegistryHost(svc.image) === "ghcr.io"
      ) {
        errors.push(
          `docker-compose.build.yml service "${serviceName}" must tag local builds as :dev (got "${svc?.image ?? "missing"}")`,
        );
      }
    }
  }

  const envSandboxLine = envExampleText
    .split(/\r?\n/u)
    .find((line) => /^\s*OMEGA_SANDBOX_IMAGE=/u.test(line));
  const expectedEnvSandbox = `OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:${version}`;
  const validEnvSandboxes = new Set(
    [...acceptedVersions].map(
      (candidate) => `OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:${candidate}`,
    ),
  );
  if (!envSandboxLine) {
    errors.push(`.env.example is missing ${expectedEnvSandbox}`);
  } else if (!validEnvSandboxes.has(envSandboxLine.trim())) {
    errors.push(`.env.example has "${envSandboxLine.trim()}", expected "${expectedEnvSandbox}"`);
  }

  for (const [relPath, content] of Object.entries(dockerfiles)) {
    const match = content.match(/^ARG\s+OMEGA_VERSION=(.+)$/mu);
    if (!match) {
      errors.push(`${relPath} is missing ARG OMEGA_VERSION=${version}`);
    } else if (!acceptedVersions.has(match[1].trim())) {
      errors.push(
        `${relPath} declares ARG OMEGA_VERSION=${match[1].trim()}, expected ${formatExpectedVersions(acceptedVersions)}`,
      );
    }
  }

  if (readmeText !== undefined) {
    errors.push(...checkReadmeVersions(version, readmeText, { acceptedVersions }));
  }

  return errors;
}

/**
 * Every pinned GHCR image tag and every "GA `v<version>`" claim in the README
 * must name the active release or package.json version.
 * @param {string} version
 * @param {string} readmeText
 * @param {{ acceptedVersions?: Set<string> }} [options]
 * @returns {string[]}
 */
export function checkReadmeVersions(version, readmeText, { acceptedVersions } = {}) {
  const validVersions = acceptedVersions ?? new Set([version]);
  const expectedLabel = validVersions.size === 1 ? "package.json" : "tag/package.json";
  const errors = [];
  const lines = readmeText.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    for (const match of lines[i].matchAll(
      /ghcr\.io\/future-agi\/(omega-[a-z0-9-]+):(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gu,
    )) {
      if (!validVersions.has(match[2])) {
        errors.push(
          `${README_FILE}:${i + 1} pins ${match[1]}:${match[2]}, expected ${match[1]}:${version} (${expectedLabel})`,
        );
      }
    }
    for (const match of lines[i].matchAll(/\bGA `v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`/gu)) {
      if (!validVersions.has(match[1])) {
        errors.push(
          `${README_FILE}:${i + 1} says GA \`v${match[1]}\`, expected \`v${version}\` (${expectedLabel})`,
        );
      }
    }
    for (const match of lines[i].matchAll(/\bOMEGA_VERSION=([^\s"'`]+)\s+docker\s+compose\b/gu)) {
      if (match[1] !== version) {
        errors.push(
          `${README_FILE}:${i + 1} overrides OMEGA_VERSION=${match[1]} on a single docker compose command; drop the override or match ${version} (package.json) so all compose profiles resolve one version`
        );
      }
    }
  }
  return errors;
}

export function checkRepoDockerComposeVersions(root = ROOT, options = {}) {
  const { version, fallbackVersion } = resolveDockerComposeVersion({ root, ...options });
  const composeText = readFileSync(join(root, "docker-compose.yml"), "utf8");
  const buildPath = join(root, BUILD_COMPOSE_FILE);
  const buildComposeText = existsSync(buildPath) ? readFileSync(buildPath, "utf8") : "";
  const envExampleText = readFileSync(join(root, ENV_TEMPLATE_FILE), "utf8");
  const dockerfiles = Object.fromEntries(
    RELEASE_DOCKERFILES.map((rel) => [rel, readFileSync(join(root, rel), "utf8")]),
  );
  const readmeText = readFileSync(join(root, README_FILE), "utf8");
  return checkDockerComposeVersions({
    version,
    fallbackVersion,
    composeText,
    envExampleText,
    dockerfiles,
    readmeText,
    buildComposeText,
  });
}

function parseCliArgs(argv) {
  const parsed = { printVersion: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--print-version") {
      parsed.printVersion = true;
    } else if (arg === "--tag" || arg === "--version") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      i += 1;
      if (arg === "--tag") parsed.tag = value;
      else parsed.version = value;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return parsed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let cli;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  let resolved;
  try {
    resolved = resolveDockerComposeVersion({ root: ROOT, tag: cli.tag, version: cli.version });
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  if (cli.printVersion) {
    process.stdout.write(`${resolved.version}\n`);
    process.exit(0);
  }

  const errors = checkRepoDockerComposeVersions(ROOT, { tag: cli.tag, version: cli.version });
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exit(1);
  }
  const summary =
    resolved.source === "package.json"
      ? `package.json (${resolved.version})`
      : `tag ${resolved.version} (package.json fallback ${resolved.fallbackVersion})`;
  console.log(`docker-compose, Dockerfile and README image versions match ${summary}`);
}
