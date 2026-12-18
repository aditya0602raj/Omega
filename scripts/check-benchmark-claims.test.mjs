import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  checkBenchmarkClaims,
  computeClaimsSha256,
  parseSha256Lock,
  validateClaimsSchema,
} from "./check-benchmark-claims.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("README.md matches release/benchmark-claims.json schema and SHA-256 lock with zero drift", () => {
  const rawBytes = readFileSync(path.join(REPO_ROOT, "release/benchmark-claims.json"));
  const claims = JSON.parse(rawBytes.toString("utf8"));
  const lock = parseSha256Lock(readFileSync(path.join(REPO_ROOT, "release/benchmark-claims.sha256"), "utf8"));
  assert.ok(lock, "release/benchmark-claims.sha256 parses cleanly");
  assert.equal(lock.target, "release/benchmark-claims.json");
  assert.equal(lock.sha256, computeClaimsSha256(rawBytes));
  assert.deepEqual(validateClaimsSchema(claims), []);

  const readmeText = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  const reproduceText = readFileSync(path.join(REPO_ROOT, "bench/REPRODUCE.md"), "utf8");
  assert.deepEqual(
    checkBenchmarkClaims({ readmeText, reproduceText, claims, rawBytes, expectedSha256: lock.sha256 }),
    []
  );
});

test("validates schema, provenance fields, unique ids, and multi-model disclosures", () => {
  const badClaims = {
    schemaVersion: 2,
    date: "Dec 14 2026",
    status: "independently-audited",
    benchmarks: [
      { id: "terminal-bench-4-1", name: "Terminal-Bench 4.1", headline: "65.15%", counts: "43/66", model: "claude-opus-5-5-led (multi-model)", cohort: "66/66", scope: "oss-runtime" },
      { id: "terminal-bench-4-1", name: "Dup", headline: "1%", counts: "", model: "", cohort: "", scope: "" },
      { id: "beam-10m", name: "BEAM 10M", headline: "75.74%", counts: "200/200", model: "claude-opus-5-5", cohort: "200/200", scope: "oss-omega-memory-opt-in" },
    ],
  };
  const problems = validateClaimsSchema(badClaims);
  assert.ok(problems.some((p) => /schemaVersion/.test(p)));
  assert.ok(problems.some((p) => /YYYY-MM-DD/.test(p)));
  assert.ok(problems.some((p) => /independent audit/.test(p)));
  assert.ok(problems.some((p) => /duplicate benchmark id/.test(p)));
  assert.ok(problems.some((p) => /terminal-bench-4-1.*'-led'/.test(p)));
  assert.ok(problems.some((p) => /terminal-bench-4-1.*dual-family/.test(p)));
  assert.ok(problems.some((p) => /beam-10m.*2-model/.test(p)));
});

test("rejects drifted SHA-256 lock and cross-repo peer byte mismatch", () => {
  const rawBytes = Buffer.from("{\"schemaVersion\":1}\n", "utf8");
  const expectedSha256 = computeClaimsSha256(rawBytes);
  const claims = { benchmarks: [] };
  const okProblems = checkBenchmarkClaims({
    readmeText: "",
    claims,
    rawBytes,
    expectedSha256,
    peerRawBytes: Buffer.from("{\"schemaVersion\":1}\n", "utf8"),
  });
  assert.deepEqual(okProblems, []);

  const driftedLock = checkBenchmarkClaims({
    readmeText: "",
    claims,
    rawBytes,
    expectedSha256: "0".repeat(64),
  });
  assert.ok(driftedLock.some((p) => /does not match release\/benchmark-claims\.sha256/.test(p)));

  const driftedPeer = checkBenchmarkClaims({
    readmeText: "",
    claims,
    rawBytes,
    expectedSha256,
    peerRawBytes: Buffer.from("{\"schemaVersion\":1} \n", "utf8"),
    peerLabel: "landing-page fixture",
  });
  assert.ok(driftedPeer.some((p) => /Cross-repo SHA-256 mismatch.*landing-page fixture/.test(p)));
});

test("rejects drifted figures, single-model or -led TB 4.1 labels, overstated Aider RSI, and 138.6× table headlines", () => {
  const claims = { benchmarks: [{ id: "t", name: "Test", headline: "98.60%", counts: "493/500" }] };
  const badReadme = [
    "| **Terminal** | Terminal-Bench 4.1 | Pure single-model `claude-opus-5-5` | **65.15%** (`43/66`) |",
    "| **Terminal** | Terminal-Bench 4.1 | `claude-opus-5-5`-led (multi-model) | **65.15%** (`43/66`) |",
    "| **Polyglot** | Aider Polyglot-225 | `claude-opus-5-5` | **99.56%** (`224/225`; zero-hidden-test RSI) |",
    "| **138.6× Cold P95** |",
    "## Why always Omega",
    "Why Omega is the ultimate framework with 138.6×.",
    "## Next",
  ].join("\n");
  const problems = checkBenchmarkClaims({ readmeText: badReadme, claims });
  assert.ok(problems.some((p) => /98\.60%/.test(p)));
  assert.ok(problems.some((p) => /493\/500/.test(p)));
  assert.ok(problems.some((p) => /Terminal-Bench 4\.1.*multi-model/.test(p)));
  assert.ok(problems.some((p) => /'-led' attribution on Terminal-Bench 4\.1/.test(p)));
  assert.ok(problems.some((p) => /overstated "zero-hidden-test RSI"/.test(p)));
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

test("rejects single-model or -led Terminal-Bench 4.1 attribution in bench/REPRODUCE.md", () => {
  const claims = { benchmarks: [] };
  const badReproduce = [
    "For **Terminal-Bench 2.1** (89 tasks) and **Terminal-Bench 4.1** (66 official Harbor tasks), switch only -d and the locked single model:",
    "# Terminal-Bench 4.1 (66 tasks: 63 CPU + 3 GPU, e.g. pure single-model claude-opus-5-5)",
    "Terminal-Bench 4.1 used a claude-opus-5-5-led setup.",
  ].join("\n");
  const problems = checkBenchmarkClaims({ readmeText: "", reproduceText: badReproduce, claims });
  assert.ok(problems.some((p) => /bench\/REPRODUCE\.md:1.*single-model\/pure/.test(p)));
  assert.ok(problems.some((p) => /bench\/REPRODUCE\.md:2.*single-model\/pure/.test(p)));
  assert.ok(problems.some((p) => /bench\/REPRODUCE\.md:3.*'-led' attribution/.test(p)));

  const goodReproduce = [
    "For **Terminal-Bench 4.1** (66 official Harbor tasks), the sealed 65.15% (43/66) v60-k1 headline run used dual-family gpt-6.2-astra + claude-opus-5-5 with fallbacks (not a single-model run). Example single-model config below may score differently.",
    "# Terminal-Bench 4.1 (66 tasks: 63 CPU + 3 GPU)",
  ].join("\n");
  assert.deepEqual(checkBenchmarkClaims({ readmeText: "", reproduceText: goodReproduce, claims }), []);
});
