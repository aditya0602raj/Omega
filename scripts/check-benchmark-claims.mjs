#!/usr/bin/env node
// Verifies that README.md headline evaluation numbers stay in sync with release/benchmark-claims.json
// and that closed private-beta TrajectDB does not headline the 138.6× needle-query tail.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function checkBenchmarkClaims({ readmeText, claims }) {
  const problems = [];
  for (const entry of claims.benchmarks ?? []) {
    if (!readmeText.includes(entry.headline)) {
      problems.push(`README.md is missing headline figure ${entry.headline} for ${entry.name} (${entry.id})`);
    }
    if (entry.counts && !readmeText.includes(entry.counts)) {
      problems.push(`README.md is missing sample count ${entry.counts} for ${entry.name} (${entry.id})`);
    }
    // A superseded figure named in the cohort as "prior ...: X/Y = Z%" must be labelled "prior"
    // on every README line that repeats it next to the benchmark name.
    for (const [, priorCounts] of (entry.cohort ?? "").matchAll(/\bprior\b[^;)]*?(\d+\/\d+)\s*=\s*\d+(?:\.\d+)?%/gi)) {
      readmeText.split(/\r?\n/u).forEach((line, i) => {
        if (line.includes(entry.name) && line.includes(priorCounts) && !/\bprior\b/i.test(line)) {
          problems.push(`README.md:${i + 1} shows superseded ${entry.name} figure ${priorCounts} without a "prior" cohort label`);
        }
      });
    }
  }
  // TrajectDB must headline 1.94× per-query median, never 138.6× Cold P95 in a table headline or Why Omega section.
  if (/\|\s*\*\*138\.6×/.test(readmeText)) {
    problems.push("README.md still uses 138.6× as a bold table headline; headline must be 1.94× per-query median with 138.6× in the needle-query footnote");
  }
  const whyStart = readmeText.indexOf("## Why always Omega");
  if (whyStart !== -1) {
    const whySection = readmeText.slice(whyStart, readmeText.indexOf("\n## ", whyStart + 1));
    if (whySection.includes("138.6×") || whySection.includes("138.6x")) {
      problems.push("README.md Why always Omega section must not repeat the 138.6× needle-query tail");
    }
    if (/ultimate framework/i.test(whySection)) {
      problems.push("README.md Why always Omega section should keep a measured tone (avoid 'ultimate framework')");
    }
  }
  return problems;
}

function main() {
  const claims = JSON.parse(readFileSync(path.join(REPO_ROOT, "release/benchmark-claims.json"), "utf8"));
  const readmeText = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  const problems = checkBenchmarkClaims({ readmeText, claims });
  if (problems.length > 0) {
    for (const p of problems) process.stderr.write(`benchmark-claims: FAIL: ${p}\n`);
    process.exit(1);
  }
  process.stdout.write(`benchmark-claims: PASS (${claims.benchmarks.length} headline benchmarks verified against README.md)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
