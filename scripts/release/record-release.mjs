#!/usr/bin/env node
/**
 * Record a published Omega 1.x release across source manifests, release metadata, Docker definitions,
 * Python/VS Code clients, and published npm receipts so source tags and `main` never lag live registries.
 *
 *   node scripts/release/record-release.mjs --version <1.x.y> --date <YYYY-MM-DD> --commit <40-hex> [--receipts <file>] [--root <dir>]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { publishedNpmName } from "./coordinates.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SEMVER_1X_RE = /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, data) {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function replaceText(file, transform) {
  if (!existsSync(file)) return false;
  const before = readFileSync(file, "utf8");
  const after = transform(before);
  if (after === before) return false;
  writeFileSync(file, after, "utf8");
  return true;
}

/** Update root, all `packages/*`, and extension manifests in `root` to `version`. */
export function updatePackageManifestVersions(root, version) {
  const updated = [];
  const candidates = [path.join(root, "package.json")];
  const packagesDir = path.join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.isDirectory()) candidates.push(path.join(packagesDir, entry.name, "package.json"));
    }
  }
  candidates.push(path.join(root, "integrations", "vscode", "package.json"));
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const data = readJson(file);
    if (data.version !== version) {
      data.version = version;
      writeJson(file, data);
      updated.push(path.relative(root, file));
    }
  }
  return updated;
}

/** Update Dockerfiles, Compose defaults, `.env.example`, README GA pins, and SDK version constants to `version`. */
export function updateClientAndContainerVersions(root, version) {
  const updated = [];
  const dockerfiles = [
    "Dockerfile",
    "docker/agent-server.Dockerfile",
    "docker/studio.Dockerfile",
    "docker/sandbox.Dockerfile",
    "docker/computer-use/Dockerfile",
  ];
  for (const rel of dockerfiles) {
    if (
      replaceText(path.join(root, rel), (text) =>
        text.replace(/^ARG OMEGA_VERSION=[^\r\n]+/mu, `ARG OMEGA_VERSION=${version}`),
      )
    ) {
      updated.push(rel);
    }
  }
  if (
    replaceText(path.join(root, "docker-compose.yml"), (text) =>
      text
        .replace(/(\$\{OMEGA_VERSION:-)[^}]+(\})/gu, `$1${version}$2`)
        .replace(
          /(ghcr\.io\/future-agi\/omega-[a-z0-9-]+:)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/gu,
          `$1${version}`,
        ),
    )
  ) {
    updated.push("docker-compose.yml");
  }
  if (
    replaceText(path.join(root, ".env.example"), (text) =>
      text.replace(
        /^(OMEGA_SANDBOX_IMAGE=ghcr\.io\/future-agi\/omega-sandbox:)[^\r\n]+/mu,
        `$1${version}`,
      ),
    )
  ) {
    updated.push(".env.example");
  }
  if (
    replaceText(path.join(root, "README.md"), (text) =>
      text
        .replace(
          /(docker pull ghcr\.io\/future-agi\/omega-[a-z0-9-]+:)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/gu,
          `$1${version}`,
        )
        .replace(/\b(GA `)v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(`)/gu, `$1v${version}$2`)
        .replace(/\b(GA )v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?( images\b)/gu, `$1v${version}$2`),
    )
  ) {
    updated.push("README.md");
  }
  if (
    replaceText(path.join(root, "sdks/python/omega_client/pyproject.toml"), (text) =>
      text.replace(/^version = "[^"]+"/mu, `version = "${version}"`),
    )
  ) {
    updated.push("sdks/python/omega_client/pyproject.toml");
  }
  if (
    replaceText(
      path.join(root, "sdks/python/omega_client/src/omega_client/_telemetry.py"),
      (text) => text.replace(/^SDK_VERSION = "[^"]+"/mu, `SDK_VERSION = "${version}"`),
    )
  ) {
    updated.push("sdks/python/omega_client/src/omega_client/_telemetry.py");
  }
  if (
    replaceText(path.join(root, "integrations/vscode/src/telemetry.ts"), (text) =>
      text.replace(/(ownStr\(options, "extensionVersion"\) \?\? ")[^"]+(")/u, `$1${version}$2`),
    )
  ) {
    updated.push("integrations/vscode/src/telemetry.ts");
  }
  if (
    replaceText(path.join(root, "packages/agent-server/src/serve/mounts/telemetry.ts"), (text) =>
      text.replace(
        /(ownField\(options, "version"\) as string \| undefined\) \?\? ")[^"]+(")/u,
        `$1${version}$2`,
      ),
    )
  ) {
    updated.push("packages/agent-server/src/serve/mounts/telemetry.ts");
  }
  return updated;
}

function readFileAtCommit(root, commit, relPath) {
  try {
    return execFileSync("git", ["show", `${commit}:${relPath}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * Append `{ version, date, commit }` to `release/version-policy.json` (idempotent on existing match)
 * and prune `.changeset/*.md` entries that shipped unchanged in `commit`.
 */
export function recordReleaseHistory(root, { version, date, commit }) {
  if (!SEMVER_1X_RE.test(version)) {
    throw new Error(`version ${JSON.stringify(version)} must stay on 1.x semver`);
  }
  if (!DATE_RE.test(date)) {
    throw new Error(`date ${JSON.stringify(date)} must be YYYY-MM-DD`);
  }
  if (!SHA_RE.test(commit)) {
    throw new Error(`commit ${JSON.stringify(commit)} must be a 40-char hex git SHA`);
  }
  const policyFile = path.join(root, "release", "version-policy.json");
  const policy = readJson(policyFile);
  const existing = (policy.releases ?? []).find((entry) => entry.version === version);
  if (existing !== undefined) {
    if (existing.date !== date || existing.commit !== commit) {
      throw new Error(
        `release/version-policy.json already records ${version} with ${existing.date} (${existing.commit})`,
      );
    }
  } else {
    policy.releases = [...(policy.releases ?? []), { version, date, commit }];
    writeJson(policyFile, policy);
  }

  const prunedChangesets = [];
  const changesetDir = path.join(root, ".changeset");
  if (existsSync(changesetDir)) {
    for (const entry of readdirSync(changesetDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "README.md") continue;
      const relPath = `.changeset/${entry.name}`;
      const committed = readFileAtCommit(root, commit, relPath);
      if (committed === null) continue;
      const working = readFileSync(path.join(root, relPath), "utf8");
      if (committed.replace(/\r\n/g, "\n").trim() === working.replace(/\r\n/g, "\n").trim()) {
        unlinkSync(path.join(root, relPath));
        prunedChangesets.push(relPath);
      }
    }
  }
  return { prunedChangesets };
}

/**
 * Update `release/npm-publish-receipts.json` from a map or array of npm publication receipts for the
 * shipped packages in `release/distribution.json`.
 */
export function updateNpmPublishReceipts(root, { version, commit, receiptsByPackage }) {
  const dist = readJson(path.join(root, "release", "distribution.json"));
  const expected = [dist.ship.cli, ...dist.ship.libraries].map((workspace) => ({
    workspace,
    published: publishedNpmName(dist, workspace),
  }));
  const receipts = [];
  for (const { workspace, published } of expected) {
    const incoming = receiptsByPackage.get(published);
    if (incoming === undefined) {
      throw new Error(`Missing npm receipt for shipped package ${published}`);
    }
    receipts.push({
      package: published,
      workspacePackage: workspace,
      version,
      registry: incoming.registry ?? "https://registry.npmjs.org/",
      publishedAt: incoming.publishedAt,
      gitHead: incoming.gitHead ?? commit,
      integrity: incoming.integrity,
      shasum: incoming.shasum,
      tarball: incoming.tarball,
      attestation: incoming.attestation,
    });
  }
  const file = path.join(root, "release", "npm-publish-receipts.json");
  writeJson(file, { version: 1, receipts });
  return receipts.length;
}

export function recordRelease({ root = REPO_ROOT, version, date, commit, receiptsByPackage }) {
  const history = recordReleaseHistory(root, { version, date, commit });
  const manifests = updatePackageManifestVersions(root, version);
  const clientsAndContainers = updateClientAndContainerVersions(root, version);
  const receiptCount =
    receiptsByPackage !== undefined
      ? updateNpmPublishReceipts(root, { version, commit, receiptsByPackage })
      : 0;
  return {
    version,
    date,
    commit,
    manifests,
    clientsAndContainers,
    prunedChangesets: history.prunedChangesets,
    receiptCount,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      date: { type: "string" },
      commit: { type: "string" },
      receipts: { type: "string" },
      root: { type: "string" },
    },
  });
  if (!values.version || !values.date || !values.commit) {
    console.error(
      "Usage: node scripts/release/record-release.mjs --version <1.x.y> --date <YYYY-MM-DD> --commit <40-hex> [--receipts <file>] [--root <dir>]",
    );
    process.exit(2);
  }
  const root = values.root ? path.resolve(values.root) : REPO_ROOT;
  let receiptsByPackage;
  if (values.receipts) {
    const raw = readJson(path.resolve(values.receipts));
    const list = Array.isArray(raw) ? raw : (raw.receipts ?? []);
    receiptsByPackage = new Map(list.map((r) => [r.package, r]));
  }
  const summary = recordRelease({
    root,
    version: values.version,
    date: values.date,
    commit: values.commit,
    receiptsByPackage,
  });
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
