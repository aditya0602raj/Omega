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
  return trajectoriesIn(files, (line) => rowField(line, "userId") === rowUserId);
}

/** The files among `files` with a row that is to go, and the lines of them that stay. A missing file has none. */
function trajectoriesIn(files: readonly string[], goes: (line: string) => boolean): UserTrajectories[] {
  return [...new Set(files.map((file) => path.resolve(file)))].flatMap((file) => {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const lines = text.split("\n").filter((line) => line.trim().length > 0), kept = lines.filter((line) => !goes(line));
    return kept.length === lines.length ? [] : [{ file, rows: lines.length - kept.length, kept }];
  });
}

/**
 * Erase the trajectories of deleted chat sessions, which hold the text of their turns: from `file`, where the chat records them,
 * and from the default files, which a chat with another store path may have copied rows from. A session id is not unique across
 * users, so only rows of the same user (or of no user) go. Returns how many rows are gone.
 */
export function eraseSessionTrajectories(sessionIds: readonly string[], options: { readonly file: string; readonly userId: string | undefined; readonly env: NodeJS.ProcessEnv }): number {
  const { file, userId, env } = options, ids = new Set<unknown>(sessionIds), rowUserId = userId === undefined ? undefined : trajectoryUserId(userId);
  const files = [file, defaultTrajectDbStorePath(env), ...(userId !== undefined ? [defaultTrajectDbStorePath(env, userId)] : [])];
  return eraseUserTrajectories(trajectoriesIn(files, (line) => ids.has(rowField(line, "sessionId")) && rowField(line, "userId") === rowUserId));
}

/** What `/delete` says about the records of the past turns: how many are gone, or why they are still there. */
export interface TurnRecordErasure { readonly turnRecordsErased: number; readonly turnRecordsKept?: string }

/** {@link eraseSessionTrajectories} for `/delete`, which empties the transcript also when the file of the records cannot be read or written. */
export function eraseTurnRecords(sessionIds: readonly string[], options: { readonly file: string; readonly userId: string | undefined; readonly env: NodeJS.ProcessEnv }): TurnRecordErasure {
  try { return { turnRecordsErased: eraseSessionTrajectories(sessionIds, options) }; } catch (error) {
    const code: unknown = error instanceof Error ? ownField(error, "code") : undefined;
    return { turnRecordsErased: 0, turnRecordsKept: typeof code === "string" ? code : "the file cannot be changed" };
  }
}

/** Erase the rows {@link findUserTrajectories} found; a file with no other row is removed. Returns how many rows are gone. */
export function eraseUserTrajectories(found: readonly UserTrajectories[]): number {
  for (const { file, kept } of found) {
    if (kept.length === 0) rmSync(file, { force: true });
    else writeFileAtomicSync(file, `${kept.join("\n")}\n`);
  }
  return found.reduce((sum, item) => sum + item.rows, 0);
}

/** A field of a stored row; a line that is no JSON object has none. */
function rowField(line: string, key: "sessionId" | "userId"): unknown {
  try { const row: unknown = JSON.parse(line); return row !== null && typeof row === "object" ? ownField(row, key) : undefined; } catch { return undefined; }
}
