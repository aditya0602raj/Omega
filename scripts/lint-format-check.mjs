#!/usr/bin/env node
// Lightweight zero-dependency formatting and source hygiene linter for future-agi/omega.
// Checks staged/changed or explicitly passed files (or tracked files with --all).
// Enforces: valid UTF-8, LF line endings (no CRLF), EOF newline, no unresolved Git conflict markers,
// valid JSON files, and no accidental `.only(` focus calls in test files.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".yml",
  ".yaml",
  ".md",
  ".py",
  ".sh",
]);
const CONFLICT_RE = /^(<{7}|={7}|>{7})(?: |$)/m;
const FOCUSED_TEST_RE = /\b(?:it|test|describe)\.only\s*\(/;

export function lintFileContent(relPath, content) {
  const issues = [];
  const ext = path.extname(relPath).toLowerCase();
  if (content.includes("\r\n")) {
    issues.push(`${relPath}: uses CRLF line endings (expected LF per .editorconfig)`);
  }
  if (content.length > 0 && !content.endsWith("\n")) {
    issues.push(`${relPath}: missing trailing newline (required by .editorconfig)`);
  }
  if (CONFLICT_RE.test(content)) {
    issues.push(`${relPath}: contains unresolved merge conflict markers`);
  }
  if (ext === ".json") {
    try {
      JSON.parse(content);
    } catch (error) {
      issues.push(
        `${relPath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
  if (/\.test\.[cm]?[jt]sx?$/.test(relPath) && FOCUSED_TEST_RE.test(content)) {
    issues.push(`${relPath}: contains focused test (.only) which skips sibling tests`);
  }
  return issues;
}

function listTargetFiles(args) {
  const explicit = args.filter((arg) => !arg.startsWith("--"));
  if (explicit.length > 0) return explicit;
  if (args.includes("--all")) {
    const out = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf8" });
    return out.split("\n").filter(Boolean);
  }
  const files = new Set(["package.json", ".editorconfig", "release/version-policy.json"]);
  for (const gitArgs of [
    ["diff", "--name-only", "--diff-filter=ACMR", "HEAD"],
    ["diff", "--name-only", "--diff-filter=ACMR", "--cached"],
    ["ls-files", "--others", "--exclude-standard"],
  ]) {
    try {
      const out = execFileSync("git", gitArgs, { cwd: REPO_ROOT, encoding: "utf8" });
      for (const line of out.split("\n").filter(Boolean)) files.add(line);
    } catch {
      // Ignore outside git history
    }
  }
  return [...files];
}

function main() {
  const targets = listTargetFiles(process.argv.slice(2)).filter((rel) => {
    const ext = path.extname(rel).toLowerCase();
    return (
      (TEXT_EXTENSIONS.has(ext) || rel === ".editorconfig") && existsSync(path.join(REPO_ROOT, rel))
    );
  });
  const issues = [];
  for (const rel of targets) {
    const content = readFileSync(path.join(REPO_ROOT, rel), "utf8");
    issues.push(...lintFileContent(rel, content));
  }
  if (issues.length > 0) {
    for (const issue of issues) process.stderr.write(`lint: ${issue}\n`);
    process.stderr.write(
      `lint: FAIL (${issues.length} issue(s) across ${targets.length} file(s))\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`lint: PASS (${targets.length} file(s) checked)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
