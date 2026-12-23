/**
 * What the commands since version 1.9.0 must not take over. The names and what Enter did with every short form are
 * recorded in `__fixtures__/slash-short-forms-1.9.0.json`; the tests that read it say which name is missing here.
 */

/** Names and aliases no command answered to in 1.9.0. */
export const SLASH_NAMES_AFTER_1_9_0: ReadonlySet<string> = new Set([
  "/add-repo",
  "/build",
  "/checkpoint-fresh",
  "/claims",
  "/continue-fresh",
  "/fresh-start",
  "/hardware-cursor",
  "/ime",
  "/lang",
  "/language",
  "/locale",
  "/manage",
  "/pr",
  "/repo-add",
  "/run-summary",
  "/secret",
  "/state",
]);

/**
 * Commands the menu lists only since 1.9.0. People type the first letters of a command and Enter without looking
 * (`/la` for `/last`), so these stand behind the older commands wherever the letters fit both.
 */
export const SLASH_LISTED_AFTER_1_9_0: ReadonlySet<string> = new Set([
  ...SLASH_NAMES_AFTER_1_9_0,
  "/add-dir --write",
  "/deep-research",
  "/permission-profile",
]);

/**
 * New commands whose whole name already ran another command in 1.9.0, with that command. The menu shows both, and
 * the first Enter only fills the new name in: `/pr` used to open `/privacy`, and now starts a push. The next runs it.
 */
export const SLASH_NAMES_THAT_RAN_ANOTHER: ReadonlyMap<string, string> = new Map([
  ["/pr", "/privacy"],
  ["/state", "/statusline"],
]);

/** The way to a built-in whose name a person's own command has: `/omega:pr`. */
export const BUILTIN_SLASH_PREFIX = "/omega:";

/** `/omega:pr x` → `/pr x`; `undefined` for a line without the prefix. */
export function builtinSlashLine(line: string): string | undefined {
  const trimmed = line.trim();
  return /^\/omega:[a-z?]/iu.test(trimmed) ? `/${trimmed.slice(BUILTIN_SLASH_PREFIX.length)}` : undefined;
}

let ownNames: () => readonly string[] = () => [];

/** Tell the chat which of these names a skill or a saved workflow of the person has. Asked anew each time. */
export function setOwnSlashNames(read: () => readonly string[]): void {
  ownNames = read;
}

/** Is this line for a command of the person whose name only became a built-in after 1.9.0? Theirs runs, as before. */
export function isOwnSlashCommand(line: string): boolean {
  const token = line.trim().split(/\s+/u, 1)[0]?.toLowerCase() ?? "";
  return SLASH_NAMES_AFTER_1_9_0.has(token) && ownNames().includes(token);
}
