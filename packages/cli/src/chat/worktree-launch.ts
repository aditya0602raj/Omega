import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { regExpTest } from "../own-fields.js";

export interface WorktreeLaunchResult {
  readonly name: string;
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly reused: boolean;
}

const VALID_WORKTREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validateWorktreeName(name: string): string {
  const trimmed = name.trim();
  if (!regExpTest(VALID_WORKTREE_NAME, trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid worktree name "${name}". Use 1-64 letters, digits, '.', '_' or '-' (no '..' or slashes).`,
    );
  }
  return trimmed;
}

/**
 * Create or reuse an isolated git worktree under `<repoRoot>/.omega/worktrees/<name>` for
 * `omega chat --worktree <name>`.
 */
export function ensureChatWorktree(options: {
  readonly name: string;
  readonly cwd: string;
  readonly runGit?: (args: readonly string[], cwd: string) => string;
}): WorktreeLaunchResult {
  const safeName = validateWorktreeName(options.name);
  const runGit =
    options.runGit ??
    ((args: readonly string[], cwd: string) =>
      execFileSync("git", [...args], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim());
  const repoRoot = runGit(["rev-parse", "--show-toplevel"], options.cwd);
  const worktreesDir = path.join(repoRoot, ".omega", "worktrees");
  mkdirSync(worktreesDir, { recursive: true });
  const worktreePath = path.join(worktreesDir, safeName);
  const branch = `omega/worktree/${safeName}`;

  if (existsSync(worktreePath)) {
    return { name: safeName, repoRoot, worktreePath, branch, reused: true };
  }
  try {
    runGit(["worktree", "add", "-b", branch, worktreePath], repoRoot);
  } catch {
    // Branch may already exist from a prior removed worktree; attach it directly.
    runGit(["worktree", "add", worktreePath, branch], repoRoot);
  }
  return { name: safeName, repoRoot, worktreePath, branch, reused: false };
}
