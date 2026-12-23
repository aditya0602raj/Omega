/**
 * The local trajectories `omega memory erase --user <id> --transcripts` erases: the rows a chat with that `--user` wrote, which
 * hold the text of its turns. They are in the user's own file, or, with `--memory-store` or a configured store path, in one
 * file several users share, and then only the rows that name the user go.
 */
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "@omega/core";
import { ownField } from "../own-fields.js";
import { loadChatConfig } from "./config.js";
import { defaultTrajectDbStorePath, trajectoryUserId } from "./trajectdb-bridge.js";

/** One trajectory file with rows of the user: the rows to erase and the lines that stay, as they are. */
export interface UserTrajectories {
  readonly file: string;
  readonly rows: number;
  readonly kept: readonly string[];
}

/** The files that hold trajectories of `userId`: the user's own, the shared default, the one beside the memory store and the configured one. */
export function findUserTrajectories(userId: string, options: { readonly memoryStorePath: string; readonly workspaceRoot: string; readonly env: NodeJS.ProcessEnv }): UserTrajectories[] {
  const { env } = options, rowUserId = trajectoryUserId(userId);
  let configured: string | undefined;
  try { configured = loadChatConfig(options.workspaceRoot, env).trajectdb?.storePath; } catch { /* a config that cannot be read names no file */ }
  const files = [defaultTrajectDbStorePath(env, userId), defaultTrajectDbStorePath(env), path.join(path.dirname(path.resolve(options.memoryStorePath)), "trajectories.jsonl"), ...(configured !== undefined ? [configured] : [])];
  return [...new Set(files.map((file) => path.resolve(file)))].flatMap((file) => {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const lines = text.split("\n").filter((line) => line.trim().length > 0), kept = lines.filter((line) => rowUser(line) !== rowUserId);
    return kept.length === lines.length ? [] : [{ file, rows: lines.length - kept.length, kept }];
  });
}

/** Erase the rows {@link findUserTrajectories} found; a file with no other row is removed. Returns how many rows are gone. */
export function eraseUserTrajectories(found: readonly UserTrajectories[]): number {
  for (const { file, kept } of found) {
    if (kept.length === 0) rmSync(file, { force: true });
    else writeFileAtomicSync(file, `${kept.join("\n")}\n`);
  }
  return found.reduce((sum, item) => sum + item.rows, 0);
}

function rowUser(line: string): unknown {
  try { const row: unknown = JSON.parse(line); return row !== null && typeof row === "object" ? ownField(row, "userId") : undefined; } catch { return undefined; }
}
