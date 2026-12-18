import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { checkBenchmarkClaims } from "./check-benchmark-claims.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("README.md matches release/benchmark-claims.json with zero drift", () => {
  const claims = JSON.parse(readFileSync(path.join(REPO_ROOT, "release/benchmark-claims.json"), "utf8"));
  const readmeText = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  assert.deepEqual(checkBenchmarkClaims({ readmeText, claims }), []);
});

test("rejects drifted figures and 138.6× table headlines", () => {
  const claims = { benchmarks: [{ id: "t", name: "Test", headline: "98.60%", counts: "493/500" }] };
  const badReadme = "| **138.6× Cold P95** |\n## Why always Omega\nWhy Omega is the ultimate framework with 138.6×.\n## Next\n";
  const problems = checkBenchmarkClaims({ readmeText: badReadme, claims });
  assert.ok(problems.some((p) => /98\.60%/.test(p)));
  assert.ok(problems.some((p) => /493\/500/.test(p)));
  assert.ok(problems.some((p) => /bold table headline/.test(p)));
  assert.ok(problems.some((p) => /Why always Omega.*138\.6/.test(p)));
  assert.ok(problems.some((p) => /ultimate framework/.test(p)));
});

test("rejects a superseded prior figure repeated without its prior label", () => {
  const claims = {
    benchmarks: [
      { id: "t", name: "Bench X", headline: "94.71%", counts: "197/208", cohort: "partial run (prior model-a Cohort-36: 34/36 = 94.44%)" }
    ]
  };
  const labelled = "| Bench X | **94.71%** (`197/208`; prior `34/36`) |\nmodel-a evaluations (`94.44%` `34/36` Bench X (prior cohort))\n";
  assert.deepEqual(checkBenchmarkClaims({ readmeText: labelled, claims }), []);
  const unlabelled = "| Bench X | **94.71%** (`197/208`; prior `34/36`) |\nmodel-a evaluations (`94.44%` `34/36` Bench X, `0.77` Other)\n";
  const problems = checkBenchmarkClaims({ readmeText: unlabelled, claims });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /README\.md:2 shows superseded Bench X figure 34\/36/);
});
