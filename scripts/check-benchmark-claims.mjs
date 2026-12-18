#!/usr/bin/env node
// Verifies that release/benchmark-claims.json matches its schema and SHA-256 lock,
// that README.md headline evaluation numbers stay in sync on matching benchmark rows,
// that companion Apache-2.0 TrajectDB does not headline the 138.6× needle-query tail,
// and (optionally via --peer / BENCHMARK_CLAIMS_PEER_PATH) that a cross-repo fixture
// matches release/benchmark-claims.json byte-for-byte.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLAIMS_REL_PATH = "release/benchmark-claims.json";
const LOCK_REL_PATH = "release/benchmark-claims.sha256";
const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function computeClaimsSha256(rawBytes) {
  return createHash("sha256").update(rawBytes).digest("hex");
}

export function parseSha256Lock(lockText) {
  const trimmed = String(lockText ?? "").trim();
  const match = /^([0-9a-f]{64})(?:\s+\*?(.+))?$/.exec(trimmed);
  if (!match) return null;
  return {
    sha256: match[1],
    target: match[2]?.trim() ?? null,
  };
}

export function validateClaimsSchema(claims) {
  const problems = [];
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    return ["release/benchmark-claims.json must be a JSON object"];
  }
  if (claims.schemaVersion !== 1) {
    problems.push(`release/benchmark-claims.json schemaVersion must be 1 (got ${JSON.stringify(claims.schemaVersion)})`);
  }
  if (typeof claims.date !== "string" || !ISO_DATE_RE.test(claims.date)) {
    problems.push(`release/benchmark-claims.json date must be YYYY-MM-DD (got ${JSON.stringify(claims.date)})`);
  }
  if (typeof claims.status !== "string" || claims.status.trim().length === 0) {
    problems.push("release/benchmark-claims.json must declare a non-empty status");
  } else if (/independently-audited/i.test(claims.status) && !/not-independently-audited/i.test(claims.status)) {
    problems.push(`release/benchmark-claims.json status "${claims.status}" claims independent audit without audit evidence`);
  }
  if (!Array.isArray(claims.benchmarks) || claims.benchmarks.length === 0) {
    problems.push("release/benchmark-claims.json must define a non-empty benchmarks array");
    return problems;
  }

  const seenIds = new Set();
  for (const entry of claims.benchmarks) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      problems.push("release/benchmark-claims.json contains a non-object benchmark entry");
      continue;
    }
    for (const field of ["id", "name", "headline", "model", "cohort", "scope"]) {
      if (typeof entry[field] !== "string" || entry[field].trim().length === 0) {
        problems.push(`release/benchmark-claims.json entry ${entry.id ?? "<missing-id>"} is missing required string field "${field}"`);
      }
    }
    if (entry.counts !== null && (typeof entry.counts !== "string" || entry.counts.trim().length === 0)) {
      problems.push(`release/benchmark-claims.json entry ${entry.id ?? "<missing-id>"} counts must be null or a non-empty string`);
    }
    if (typeof entry.id === "string" && entry.id.trim().length > 0) {
      if (seenIds.has(entry.id)) {
        problems.push(`release/benchmark-claims.json has duplicate benchmark id "${entry.id}"`);
      }
      seenIds.add(entry.id);
    }
    if (entry.id === "terminal-bench-4-1") {
      if (typeof entry.model === "string" && !/multi-model/i.test(entry.model)) {
        problems.push(`release/benchmark-claims.json entry terminal-bench-4-1 model must disclose multi-model (got "${entry.model}")`);
      }
      if (typeof entry.model === "string" && /(?:-led\b|\bled\s+by\b)/i.test(entry.model)) {
        problems.push(`release/benchmark-claims.json entry terminal-bench-4-1 model must not use single-model '-led' attribution (got "${entry.model}")`);
      }
      if (typeof entry.model === "string" && (!/gpt-6\.2-astra/i.test(entry.model) || !/claude-opus-5-5/i.test(entry.model))) {
        problems.push(`release/benchmark-claims.json entry terminal-bench-4-1 model must disclose dual-family gpt-6.2-astra + claude-opus-5-5 (got "${entry.model}")`);
      }
      if (typeof entry.cohort === "string" && /(?:-led\b|\bled\s+by\b)/i.test(entry.cohort)) {
        problems.push(`release/benchmark-claims.json entry terminal-bench-4-1 cohort must not use single-model '-led' attribution`);
      }
    }
    if (entry.id === "beam-10m" && typeof entry.model === "string" && !/2-model/i.test(entry.model)) {
      problems.push(`release/benchmark-claims.json entry beam-10m model must disclose 2-model scout/zoom setup (got "${entry.model}")`);
    }
    if (entry.id === "trajectdb-parity" && typeof entry.headline === "string" && /138\.6/.test(entry.headline)) {
      problems.push("release/benchmark-claims.json entry trajectdb-parity must headline 1.94× per-query median, not 138.6× tail P95");
    }
  }
  return problems;
}

export function checkBenchmarkClaims({
  readmeText,
  reproduceText = null,
  claims,
  rawBytes = null,
  expectedSha256 = null,
  peerRawBytes = null,
  peerLabel = "peer benchmark-claims fixture",
}) {
  const problems = [];

  if (claims && typeof claims === "object" && claims.schemaVersion !== undefined) {
    problems.push(...validateClaimsSchema(claims));
  }

  if (rawBytes !== null && expectedSha256 !== null) {
    const actualSha256 = computeClaimsSha256(rawBytes);
    if (!SHA256_RE.test(expectedSha256)) {
      problems.push(`release/benchmark-claims.sha256 must contain a 64-hex SHA-256 digest (got "${expectedSha256}")`);
    } else if (actualSha256 !== expectedSha256) {
      problems.push(
        `release/benchmark-claims.json SHA-256 (${actualSha256}) does not match release/benchmark-claims.sha256 (${expectedSha256})`
      );
    }
  }

  if (rawBytes !== null && peerRawBytes !== null) {
    const canonicalSha256 = computeClaimsSha256(rawBytes);
    const peerSha256 = computeClaimsSha256(peerRawBytes);
    if (canonicalSha256 !== peerSha256 || !Buffer.from(rawBytes).equals(Buffer.from(peerRawBytes))) {
      problems.push(
        `Cross-repo SHA-256 mismatch: release/benchmark-claims.json (${canonicalSha256}) !== ${peerLabel} (${peerSha256})`
      );
    }
  }

  const readmeLines = readmeText.split(/\r?\n/u);
  for (const entry of claims.benchmarks ?? []) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.headline === "string" && !readmeText.includes(entry.headline)) {
      problems.push(`README.md is missing headline figure ${entry.headline} for ${entry.name} (${entry.id})`);
    }
    if (entry.counts && !readmeText.includes(entry.counts)) {
      problems.push(`README.md is missing sample count ${entry.counts} for ${entry.name} (${entry.id})`);
    }
    if (typeof entry.name === "string" && typeof entry.headline === "string") {
      const baseName = entry.name.replace(/\s*\([^)]*\)\s*$/, "");
      const hasMatchingRow = readmeLines.some(
        (line) =>
          line.includes(baseName) &&
          line.includes(entry.headline) &&
          (!entry.counts || line.includes(entry.counts))
      );
      if (!hasMatchingRow) {
        problems.push(
          `README.md has no single row/entry pairing "${baseName}" with headline ${entry.headline}${entry.counts ? ` and counts ${entry.counts}` : ""} (${entry.id})`
        );
      }
    }
    // A superseded figure named in the cohort as "prior ...: X/Y = Z%" must be labelled "prior"
    // on every README line that repeats it next to the benchmark name.
    for (const [, priorCounts] of (entry.cohort ?? "").matchAll(/\bprior\b[^;)]*?(\d+\/\d+)\s*=\s*\d+(?:\.\d+)?%/gi)) {
      readmeLines.forEach((line, i) => {
        if (line.includes(entry.name) && line.includes(priorCounts) && !/\bprior\b/i.test(line)) {
          problems.push(`README.md:${i + 1} shows superseded ${entry.name} figure ${priorCounts} without a "prior" cohort label`);
        }
      });
    }
  }

  // Terminal-Bench 4.1 43/66 is a dual-family single-run multi-model result and must never be labelled
  // pure single-model or attributed to a single lead model with '-led' / 'led by'.
  readmeLines.forEach((line, i) => {
    const mentionsTb41 =
      line.includes("Terminal-Bench 4.1") ||
      (line.includes("TB 4.1") && (line.includes("v60-k1") || line.includes("43/66")));
    if (mentionsTb41) {
      if (
        /(?:pure\s+(?:single-model|claude-opus-5-5)|(?<!not a single-run or )(?<!not single-run or )single-model)/i.test(
          line
        )
      ) {
        problems.push(`README.md:${i + 1} labels Terminal-Bench 4.1 as single-model/pure; 43/66 is a dual-family multi-model run`);
      }
      if (/(?:`?-led\b|\bled\s+by\b)/i.test(line)) {
        problems.push(
          `README.md:${i + 1} uses single-model '-led' attribution on Terminal-Bench 4.1; credit dual-family gpt-6.2-astra + claude-opus-5-5`
        );
      }
    }
    if (line.includes("Aider Polyglot-225") && /zero-hidden-test\s+RSI\b/i.test(line)) {
      problems.push(
        `README.md:${i + 1} uses overstated "zero-hidden-test RSI" on Aider Polyglot-225 (+1 task NS lift); describe as an evolutionary run vs matched 212/225 seed`
      );
    }
  });

  // bench/REPRODUCE.md must not attribute Terminal-Bench 4.1 to a pure/locked single model
  // or use single-model '-led' / 'led by' labels.
  if (typeof reproduceText === "string") {
    const reproduceLines = reproduceText.split(/\r?\n/u);
    reproduceLines.forEach((line, i) => {
      const mentionsTb41 =
        line.includes("Terminal-Bench 4.1") ||
        (line.includes("TB 4.1") && (line.includes("v60-k1") || line.includes("43/66")));
      if (!mentionsTb41) return;
      const hasSingleModelDisclaimer =
        /\bnot\s+(?:a\s+)?(?:single-run\s+or\s+)?single-model\b/i.test(line) ||
        /\bexample\s+(?:single-model|config)/i.test(line) ||
        /\bmay\s+score\s+differently\b/i.test(line);
      if (
        /(?:pure\s+(?:single-model|claude-opus-5-5)|locked\s+single\s+model)/i.test(line) ||
        (/single-model/i.test(line) && !hasSingleModelDisclaimer)
      ) {
        problems.push(
          `bench/REPRODUCE.md:${i + 1} labels Terminal-Bench 4.1 as single-model/pure; 43/66 is a dual-family multi-model run`
        );
      }
      if (/(?:`?-led\b|\bled\s+by\b)/i.test(line)) {
        problems.push(
          `bench/REPRODUCE.md:${i + 1} uses single-model '-led' attribution on Terminal-Bench 4.1; credit dual-family gpt-6.2-astra + claude-opus-5-5`
        );
      }
    });
  }

  // TrajectDB must headline 1.94× per-query median, never 138.6× Cold P95 in a table headline or Why Omega section.
  if (/\|\s*\*\*138\.6×/.test(readmeText)) {
    problems.push("README.md still uses 138.6× as a bold table headline; headline must be 1.94× per-query median with 138.6× in the needle-query footnote");
  }
  const whyStart = readmeText.indexOf("## Why always Omega");
  if (whyStart !== -1) {
    const nextHeading = readmeText.indexOf("\n## ", whyStart + 1);
    const whySection = nextHeading === -1 ? readmeText.slice(whyStart) : readmeText.slice(whyStart, nextHeading);
    if (whySection.includes("138.6×") || whySection.includes("138.6x")) {
      problems.push("README.md Why always Omega section must not repeat the 138.6× needle-query tail");
    }
    if (/ultimate framework/i.test(whySection)) {
      problems.push("README.md Why always Omega section should keep a measured tone (avoid 'ultimate framework')");
    }
  }
  return problems;
}

function parseCliArgs(argv) {
  let peerPath = process.env.BENCHMARK_CLAIMS_PEER_PATH || null;
  let checkSiblingPeer = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--peer" && argv[i + 1]) {
      peerPath = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--check-peer") {
      checkSiblingPeer = true;
    }
  }
  if (!peerPath && checkSiblingPeer) {
    peerPath = path.resolve(REPO_ROOT, "../landing-page/tests/fixtures/omega-benchmark-claims.json");
  }
  return { peerPath };
}

function main() {
  const { peerPath } = parseCliArgs(process.argv.slice(2));
  const claimsPath = path.join(REPO_ROOT, CLAIMS_REL_PATH);
  const lockPath = path.join(REPO_ROOT, LOCK_REL_PATH);
  const rawBytes = readFileSync(claimsPath);
  const claims = JSON.parse(rawBytes.toString("utf8"));
  const readmeText = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  const reproducePath = path.join(REPO_ROOT, "bench/REPRODUCE.md");
  const reproduceText = existsSync(reproducePath) ? readFileSync(reproducePath, "utf8") : null;

  const problems = [];
  let expectedSha256 = null;
  if (!existsSync(lockPath)) {
    problems.push(`Missing SHA-256 parity lockfile: ${LOCK_REL_PATH}`);
  } else {
    const parsedLock = parseSha256Lock(readFileSync(lockPath, "utf8"));
    if (!parsedLock) {
      problems.push(`Malformed SHA-256 parity lockfile: ${LOCK_REL_PATH}`);
    } else {
      expectedSha256 = parsedLock.sha256;
      if (parsedLock.target && parsedLock.target !== CLAIMS_REL_PATH) {
        problems.push(`${LOCK_REL_PATH} target must be ${CLAIMS_REL_PATH} (got "${parsedLock.target}")`);
      }
    }
  }

  let peerRawBytes = null;
  if (peerPath) {
    if (!existsSync(peerPath)) {
      problems.push(`Cross-repo peer benchmark-claims file not found: ${peerPath}`);
    } else {
      peerRawBytes = readFileSync(peerPath);
    }
  }

  problems.push(
    ...checkBenchmarkClaims({
      readmeText,
      reproduceText,
      claims,
      rawBytes,
      expectedSha256,
      peerRawBytes,
      peerLabel: peerPath ?? "peer benchmark-claims fixture",
    })
  );

  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`benchmark-claims: FAIL: ${p}\n`);
    process.exit(1);
  }
  const sha256 = computeClaimsSha256(rawBytes);
  const peerSuffix = peerRawBytes ? "; peer=MATCH" : "";
  process.stdout.write(
    `benchmark-claims: PASS (${claims.benchmarks.length} headline benchmarks verified against README.md; sha256=${sha256}${peerSuffix})\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
