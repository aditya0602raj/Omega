// walk.sh reads the deployment's URL and token file from `omega deploy --local-docker`, then checks its health. The short summary a
// first deploy prints has no Token file row and no printf | curl health line (deploy-command.ts localShortLines), so the walk takes
// the token file from the printed call line and writes the health line itself. This runs walk.sh's own lines on both summaries,
// with a stand-in curl, and checks that a line the walk did not find fails its check instead of passing as `bash -c ""`.
//
//   node --test examples/journeys/agents/walk-deploy-lines.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const walk = readFileSync(fileURLToPath(new URL("./walk.sh", import.meta.url)), "utf8");
const lines = walk.split("\n");

/** walk.sh's lines from the one that starts with `from` up to, not including, the one that starts with `to`. */
function slice(from, to) {
  const start = lines.findIndex((text) => text.startsWith(from));
  const end = lines.findIndex((text, index) => index > start && text.startsWith(to));
  assert.ok(start >= 0 && end > start, `walk.sh has ${from} ... ${to}`);
  return lines.slice(start, end).join("\n");
}

// say, check, show, run_printed and check_logged, as walk.sh defines them; finish is a stub (the walk runs with --keep-going).
const helpers = slice("say() {", "cleanup() {");
// From the URL to the health check's output: what step 4 reads and how step 5 runs the health line.
const deployLines = slice('url="$(sed', 'show "curl /health"');

function walkDeployLines(deployOutput) {
  const work = mkdtempSync(path.join(tmpdir(), "walk-deploy-lines-"));
  try {
    mkdirSync(path.join(work, "logs"));
    mkdirSync(path.join(work, "bin"));
    const tokenFile = path.join(work, "token");
    writeFileSync(tokenFile, "tok-123\n");
    // The stand-in curl prints the header it read from standard input (-H @-) and the URL it was given.
    writeFileSync(path.join(work, "bin", "curl"), '#!/usr/bin/env bash\nheader="$(cat)"\nprintf \'%s %s\\n\' "$header" "${!#}"\n');
    chmodSync(path.join(work, "bin", "curl"), 0o755);
    writeFileSync(path.join(work, "logs", "deploy.txt"), deployOutput(tokenFile));
    const script = [
      "set -u",
      'work="$1"; transcript="$work/transcript.txt"; : > "$transcript"; failed=0; keep_going=1',
      'export PATH="$work/bin:$PATH"',
      helpers,
      "finish() { :; }",
      deployLines,
      'printf "failed=%s\\n" "$failed"'
    ].join("\n");
    const run = spawnSync("bash", ["-c", script, "walk", work], { encoding: "utf8" });
    let health = "";
    try { health = readFileSync(path.join(work, "logs", "curl-health.txt"), "utf8"); } catch { health = ""; }
    return { run, health, tokenFile };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const DEPLOY_URL = "http://127.0.0.1:18100";

test("the short summary: the token file comes from the call line and the walk writes the health line", () => {
  const { run, health } = walkDeployLines((token) => [
    "Deployed walk-1 revision 1 to local Docker",
    `  URL             ${DEPLOY_URL}`,
    "  Call it",
    `    omega runs create --entry support --input '"Hello"' --wait --server ${DEPLOY_URL} --token-file ${token}`,
    "  Next steps",
    `    omega runs list --server ${DEPLOY_URL} --token-file ${token}`,
    "    omega deploy logs --local-docker --name walk-1",
    "    omega deploy teardown --local-docker --name walk-1",
    "  Details: https://example.invalid/deploy#the-local-docker-summary",
    ""
  ].join("\n"));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /no health line printed; from the URL and token file: printf /);
  assert.match(run.stdout, /CHECK ok    the deploy printed its URL and a token file that exists/);
  assert.match(run.stdout, /CHECK ok    the health line, run as written/);
  assert.match(run.stdout, /failed=0/);
  assert.equal(health, `Authorization: Bearer tok-123 ${DEPLOY_URL}/health\n`);
});

test("the full summary: the printed Token file row and health line are used as printed", () => {
  const { run, health } = walkDeployLines((token) => [
    "Deployed walk-1 revision 2 to local Docker (replaced revision 1)",
    `  URL             ${DEPLOY_URL}`,
    `  Health          ${DEPLOY_URL}/health`,
    `  Token file      ${token} (send its contents as Authorization: Bearer)`,
    "  Next steps",
    `    printf 'Authorization: Bearer %s\\n' "$(cat ${token})" | curl -H @- ${DEPLOY_URL}/health`,
    "    omega deploy logs --local-docker --name walk-1",
    ""
  ].join("\n"));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /printed: printf 'Authorization: Bearer %s\\n' /);
  assert.match(run.stdout, /failed=0/);
  assert.equal(health, `Authorization: Bearer tok-123 ${DEPLOY_URL}/health\n`);
});

test("an empty line to run fails its check, and so does a check with no command", () => {
  const script = [
    "set -u",
    'work="$1"; transcript="$work/transcript.txt"; : > "$transcript"; failed=0; keep_going=1',
    helpers,
    "finish() { :; }",
    'check "an empty printed line" run_printed "" "$work/out.txt"',
    'cat "$work/out.txt"',
    'check "a blank printed line" run_printed "   " "$work/out.txt"',
    'check "no command"',
    'printf "failed=%s\\n" "$failed"'
  ].join("\n");
  const work = mkdtempSync(path.join(tmpdir(), "walk-deploy-lines-"));
  try {
    const run = spawnSync("bash", ["-c", script, "walk", work], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /CHECK FAIL  an empty printed line/);
    assert.match(run.stdout, /no line to run: the expected line was not in the command's output/);
    assert.match(run.stdout, /CHECK FAIL  a blank printed line/);
    assert.match(run.stdout, /CHECK FAIL  no command/);
    assert.match(run.stdout, /failed=1/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
