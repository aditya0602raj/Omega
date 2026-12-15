#!/usr/bin/env node
// `pnpm format` formats, and `pnpm format --check` checks, the JavaScript and TypeScript files this branch adds,
// with Biome (biome.json). Only added files: most existing files predate the formatter, and rewriting one a change
// merely touches would bury that change in a whole-file diff. `--all` formats or checks every file instead.
//
//   pnpm format                    format the files added since the base branch (and untracked new files)
//   pnpm format --check            exit 1 when one of them is not formatted; CI runs this on every pull request
//   pnpm format --all [--check]    every file biome.json includes
//   --base <ref>                   compare with <ref> instead of origin/main (or main); OMEGA_FORMAT_BASE also sets it
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FORMATTED_EXTENSIONS = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"];

export function parseArgs(argv, env = {}) {
  const options = { check: false, all: false, base: env.OMEGA_FORMAT_BASE || null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--all") options.all = true;
    else if (arg === "--base") {
      options.base = argv[i + 1];
      i += 1;
      if (!options.base) throw new Error("--base needs a git ref");
    } else if (arg.startsWith("--base=")) options.base = arg.slice("--base=".length);
    else throw new Error(`unknown option ${arg} (use --check, --all or --base <ref>)`);
  }
  return options;
}

// The files a format run covers: added or untracked, with an extension Biome formats, in a stable order.
export function selectFiles(paths) {
  return [...new Set(paths.map((path) => path.trim()).filter(Boolean))]
    .filter((path) => FORMATTED_EXTENSIONS.some((ext) => path.endsWith(ext)))
    .sort();
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout ?? "", err: result.stderr ?? "" };
}

export function resolveBase(base, cwd = ROOT) {
  const candidates = base ? [base] : ["origin/main", "main"];
  for (const ref of candidates) {
    if (git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd).ok) {
      const mergeBase = git(["merge-base", ref, "HEAD"], cwd);
      if (mergeBase.ok) return mergeBase.out.trim();
    }
  }
  throw new Error(
    `cannot find the base branch (${candidates.join(" or ")}); pass --base <ref> or use --all`,
  );
}

export function addedFiles(base, cwd = ROOT) {
  const added = git(["diff", "--name-only", "--diff-filter=A", "--no-renames", base], cwd);
  if (!added.ok) throw new Error(`git diff failed: ${added.err.trim()}`);
  const untracked = git(["ls-files", "--others", "--exclude-standard"], cwd);
  if (!untracked.ok) throw new Error(`git ls-files failed: ${untracked.err.trim()}`);
  // A file added and then deleted again before the commit is still in the diff's list.
  return selectFiles([...added.out.split("\n"), ...untracked.out.split("\n")]).filter((path) =>
    existsSync(join(cwd, path)),
  );
}

export function biomeArgs({ check, all }, files) {
  const args = ["format", "--no-errors-on-unmatched", "--files-ignore-unknown=true"];
  if (!check) args.push("--write");
  return all ? [...args, "."] : [...args, ...files];
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`format: ${error.message}`);
    return 2;
  }
  let files = [];
  if (!options.all) {
    try {
      files = addedFiles(resolveBase(options.base));
    } catch (error) {
      console.error(`format: ${error.message}`);
      return 2;
    }
    if (files.length === 0) {
      console.log(
        "format: no added JavaScript or TypeScript files to " +
          (options.check ? "check" : "format"),
      );
      return 0;
    }
  }
  let biome;
  try {
    biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
  } catch {
    console.error("format: @biomejs/biome is not installed; run pnpm install first");
    return 2;
  }
  const result = spawnSync(process.execPath, [biome, ...biomeArgs(options, files)], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`format: could not run biome (${result.error.message})`);
    return 2;
  }
  if (result.status !== 0 && options.check)
    console.error("format: run `pnpm format` to fix the files above");
  return result.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = main();
