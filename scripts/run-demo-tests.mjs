#!/usr/bin/env node
// pnpm test:demos: runs every demo replay test (each root `test:demo-*` script of package.json) one after the other,
// whether or not an earlier one failed, then prints one line per demo and exits 1 if any failed. A new demo joins the
// run by adding its `test:demo-<name>` script; no list here to keep in step.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The demo test scripts of a package.json `scripts` object, in their written order. */
export function demoScripts(scripts) {
  return Object.keys(scripts ?? {}).filter((name) => /^test:demo-[\w-]+$/.test(name));
}

/** The summary lines and the exit code for results `{ script, status, seconds }`. */
export function summarize(results) {
  const failed = results.filter((result) => result.status !== 0);
  const lines = ["", "Demo tests:"];
  for (const { script, status, seconds } of results) {
    lines.push(`  ${status === 0 ? "pass" : "FAIL"}  ${script} (${seconds.toFixed(1)} s${status === 0 ? "" : `, exit ${status}`})`);
  }
  if (results.length === 0) lines.push("  none: package.json has no test:demo-* script");
  lines.push(`${results.length - failed.length} of ${results.length} demo tests passed.`);
  return { lines, exitCode: failed.length > 0 || results.length === 0 ? 1 : 0 };
}

/** Runs each script with `run(script)` (it returns the exit status) and summarizes. */
export function runAll(scripts, run, now = () => performance.now()) {
  const results = [];
  for (const script of scripts) {
    const start = now();
    const status = run(script);
    results.push({ script, status, seconds: (now() - start) / 1000 });
  }
  return summarize(results);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const scripts = demoScripts(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts);
  const { lines, exitCode } = runAll(scripts, (script) => {
    console.log(`\n> pnpm run ${script}`);
    const result = spawnSync("pnpm", ["run", script], { cwd: ROOT, stdio: "inherit" });
    return result.status ?? 1;
  });
  console.log(lines.join("\n"));
  process.exit(exitCode);
}
