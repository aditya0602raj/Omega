import { statSync } from "node:fs";
import path from "node:path";
import type { ToolResult } from "@omega/core";
import { ownField } from "../own-fields.js";
import {
  extractChangedFilesFromToolResults,
  MUTATING_TOOL_NAMES,
  SHELL_WRITING_TOOL_NAMES,
} from "./verify-tree.js";

/** A file's change time can be a clock tick behind `Date.now()`. */
const CLOCK_TICK_MS = 100;

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

/**
 * Whether a result says that its tool changed no file. A file tool reports a refusal or a failed match as
 * `{ ok: false, path, error }` inside a call that itself went through, so `result.ok` alone does not tell.
 * An edit that was written before a later step failed is not such a result.
 */
export function changedNothing(result: ToolResult): boolean {
  if (result.ok === false) return true;
  const content = fields(result.content);
  if (content === undefined || !MUTATING_TOOL_NAMES.has(result.name)) return false;
  if (ownField(content, "ok") !== false || ownField(content, "editApplied") === true) return false;
  const verification = fields(ownField(content, "verification"));
  return verification === undefined || ownField(verification, "status") !== "mismatch";
}

/**
 * The workspace-relative files that this turn's tools report as written, for text that shows them as done. Only a
 * result that succeeded counts: a file tool that did not say `ok: false`, or a command that ended with exit code 0.
 * A command can end well although one of its writes failed or was skipped, so a file named by a command must also
 * have changed since `turnStartedAtMs`.
 */
export function writtenFilesFromToolResults(
  toolResults: readonly ToolResult[] | undefined,
  workspaceRoot: string,
  turnStartedAtMs: number,
): string[] {
  const written = new Set<string>();
  for (const result of toolResults ?? []) {
    const content = fields(result.content);
    if (result.ok === false || content === undefined || ownField(content, "ok") === false) continue;
    if (MUTATING_TOOL_NAMES.has(result.name)) {
      // A patch over several files names them in `committed`.
      const committed = ownField(content, "committed");
      const named: ToolResult = Array.isArray(committed)
        ? { ...result, content: { changedFiles: committed } }
        : result;
      for (const file of extractChangedFilesFromToolResults([named], workspaceRoot))
        written.add(file);
    } else if (SHELL_WRITING_TOOL_NAMES.has(result.name) && ownField(content, "exitCode") === 0) {
      if (ownField(content, "timedOut") === true || ownField(content, "cancelled") === true)
        continue;
      for (const file of extractChangedFilesFromToolResults([result], workspaceRoot)) {
        if (changedSince(path.resolve(workspaceRoot, file), turnStartedAtMs)) written.add(file);
      }
    }
  }
  return [...written].sort();
}

function changedSince(file: string, sinceMs: number): boolean {
  try {
    return statSync(file).ctimeMs >= sinceMs - CLOCK_TICK_MS;
  } catch {
    return false;
  }
}
