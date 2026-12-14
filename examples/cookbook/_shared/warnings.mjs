/**
 * Process warnings a recipe prints on stderr, checked against its README.
 *
 *   envShowingWarnings(env)                the keyless child env with NODE_NO_WARNINGS removed
 *   printedWarnings(stderr)                the warnings Node printed, by code (OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT)
 *                                          or, for a warning with no code, by type (ExperimentalWarning)
 *   unexplainedWarnings(stderr, readme)    the printed warnings the README file never names
 *
 * run-all.mjs sets NODE_NO_WARNINGS for every test, so a test that checks what a reader sees spawns the
 * recipe with envShowingWarnings().
 */

import { readFileSync } from "node:fs";

// `(node:123) [CODE] Warning: text` or `(node:123) ExperimentalWarning: text`.
const WARNING_LINE = /^\(node:\d+\) (?:\[([A-Za-z0-9_]+)\] )?([A-Za-z]*Warning):/gm;

/** A copy of `env` for a keyless child process that prints its warnings as a reader's terminal does. */
export function envShowingWarnings(env = process.env) {
  const copy = { ...env };
  delete copy.NODE_NO_WARNINGS;
  delete copy.OMEGA_LIVE_VERTEX;
  return copy;
}

/** The warnings in `stderr`, each named once: its code when it has one, else its type. */
export function printedWarnings(stderr) {
  return [...new Set([...String(stderr ?? "").matchAll(WARNING_LINE)].map((match) => match[1] ?? match[2]))];
}

/** The warnings in `stderr` that the README at `readme` (a path or file URL) does not mention by name. */
export function unexplainedWarnings(stderr, readme) {
  const text = readFileSync(readme, "utf8");
  return printedWarnings(stderr).filter((name) => !text.includes(name));
}
