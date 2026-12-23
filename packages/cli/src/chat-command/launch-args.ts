/**
 * Two launch arguments `omega chat` used to drop without a word, both reached from scripts:
 *
 * - A prompt given as an argument (`omega chat --json "hello"`). Every token that is not a flag or a
 *   flag's value was ignored, so the command opened a session, read no turn, printed nothing and exited 0.
 *   {@link chatPromptArgument} collects those tokens; chat runs them as one turn and exits.
 * - `--model <backend>:<model>` with no `--backend`, the form `omega agents run --model` takes. The colon
 *   form is not a registry route (`<provider>/<model>`), so it was read as a bare model id with no backend,
 *   and chat fell back to the offline echo model. {@link expandBackendModelArgument} turns it into
 *   `--backend <backend> --model <model>`, so a missing key fails with that backend's own message.
 */
import path from "node:path";

import { chatProviderCatalogEntryForBackend } from "../chat/provider-catalog-data.js";
import type { ChatAttachmentRef } from "../chat/attachment-input.js";
import { chatLaunchFlagTakesValue } from "./launch-flag-redirects.js";
import { CHAT_TUI_BOOL_FLAGS, CHAT_TUI_VALUE_FLAGS } from "./tui-routing.js";

export interface ChatPromptArgument {
  /** The prompt: the positional tokens joined with single spaces. */
  readonly text: string;
  /** The launch arguments without the prompt tokens. */
  readonly rest: readonly string[];
}

export interface ChatAttachmentArguments {
  /** The launch arguments without attachment flags or their values. */
  readonly rest: readonly string[];
  /** Attachment paths in the order they appeared on the command line. */
  readonly attachments: readonly ChatAttachmentRef[];
}

/**
 * The launch arguments at `--`: the flags before it, and the prompt text after it with the `--` itself. Every reader of a
 * flag reads `flags` only, so that a prompt may hold the words of any flag.
 */
export function splitAtPromptText(args: readonly string[]): {
  readonly flags: readonly string[];
  readonly promptText: readonly string[];
} {
  const end = args.indexOf("--");
  return end < 0
    ? { flags: args, promptText: [] }
    : { flags: args.slice(0, end), promptText: args.slice(end) };
}

/**
 * The launch arguments with each `--flag=value` of a chat flag that takes a value as the two arguments `--flag value`,
 * the form every reader of them knows. Up to 1.9 chat accepted the joined form and ignored it for most flags, so a value
 * that cannot be used, or that would open more than it says ({@link flagValueLeftOut}), is taken out: a script that ran
 * with it still runs, and so is one whose flag is there in two words too. `--session=<id>` and `--continue=<title>` stay as
 * typed: they count only for a saved session ({@link joinedSession}). What follows `--` is prompt text.
 */
export function separateFlagValues(args: readonly string[]): readonly string[] {
  const { flags, promptText } = splitAtPromptText(args);
  return [
    ...flags.flatMap((token) => {
      const joined = joinedFlagValue(flags, token);
      if (joined === undefined) return isBlankContinue(token) ? [] : [token];
      if (joined.twice || flagValueLeftOut(joined) !== undefined) return [];
      return joined.flag === "--session" ? [token] : [joined.flag, joined.value];
    }),
    ...promptText,
  ];
}

/** Extract repeatable launch-level --image and --attach flags without changing their order. */
export function chatAttachmentArguments(args: readonly string[]): ChatAttachmentArguments {
  const rest: string[] = [];
  const attachments: ChatAttachmentRef[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    const equals = token.indexOf("=");
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (flag !== "--image" && flag !== "--attach") {
      rest.push(token);
      continue;
    }
    const value = equals < 0 ? args[index + 1] : token.slice(equals + 1);
    if (value !== undefined && value.length > 0 && (equals >= 0 || !value.startsWith("--"))) {
      attachments.push({ kind: flag === "--image" ? "image" : "file", path: value });
      if (equals < 0) index += 1;
    }
  }
  return { rest, attachments };
}

/**
 * The positional tokens of a chat launch, joined into one prompt, or `undefined` when there are none.
 * A value flag consumes the next token when that token is not itself a flag, as `unknownChatTuiFlags`
 * and `valueAfter` read it, so `--model gpt-5` keeps its value. `--continue` is a switch; chat-command.ts turns a title after it into `--continue=<title>` first.
 * Tokens that start with `-` are never part of the prompt.
 */
export function chatPromptArgument(args: readonly string[]): ChatPromptArgument | undefined {
  const prompt: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === "--") {
      prompt.push(...args.slice(index + 1));
      break;
    }
    if (token.startsWith("-")) {
      rest.push(token);
      const takesValue = !token.includes("=") && chatLaunchFlagTakesValue(token, CHAT_TUI_VALUE_FLAGS);
      const next = args[index + 1];
      if (takesValue && next !== undefined && !next.startsWith("--")) {
        rest.push(next);
        index += 1;
      }
      continue;
    }
    prompt.push(token);
  }
  const text = prompt.join(" ").trim();
  return text.length > 0 ? { text, rest } : undefined;
}

/**
 * True when the caller explicitly passed a prompt argument that is empty/whitespace
 * (e.g. `omega chat ""` or `omega chat -p ""` or `omega chat -p`), so the CLI rejects it
 * immediately with a usage error instead of falling through into interactive mode.
 */
export function hasEmptyChatPromptArgument(args: readonly string[]): boolean {
  let sawPromptFlag = false;
  const prompt: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === "--") {
      prompt.push(...args.slice(index + 1));
      break;
    }
    if (token === "-p" || token === "--prompt") {
      sawPromptFlag = true;
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--")) {
        return true;
      }
      prompt.push(next);
      index += 1;
      continue;
    }
    if (token.startsWith("--prompt=")) {
      sawPromptFlag = true;
      prompt.push(token.slice("--prompt=".length));
      continue;
    }
    if (token.startsWith("-")) {
      const takesValue = token === "--continue" || (!token.includes("=") && chatLaunchFlagTakesValue(token, CHAT_TUI_VALUE_FLAGS)); // the word after --continue is never the empty prompt
      const next = args[index + 1];
      if (takesValue && next !== undefined && !next.startsWith("--")) {
        index += 1;
      }
      continue;
    }
    prompt.push(token);
  }
  if (prompt.length === 0) return sawPromptFlag;
  return prompt.join(" ").trim().length === 0;
}

/** One turn of input: the prompt, then end of input, so chat answers it and exits. */
export async function* singleTurnInput(text: string): AsyncIterable<string> {
  yield text;
}

/**
 * `--model <backend>:<model>` with no `--backend` becomes `--backend <backend> --model <model>` when
 * `<backend>` is a chat backend (`openai:gpt-4o-mini`, `ollama:qwen2.5:3b`). Anything else is returned
 * unchanged: an explicit `--backend` wins, and a colon inside a bare model id (`qwen2.5:3b`) is not a
 * backend name.
 */
/** Session-only plugin directories. Relative paths are anchored to the chat workspace, never written to the registry. */
export function pluginDirectoriesFromChatArgs(args: readonly string[], workspaceRoot: string): readonly string[] {
  const roots: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    const value = token === "--plugin-dir"
      ? args[index + 1]
      : token.startsWith("--plugin-dir=") ? token.slice("--plugin-dir=".length) : undefined;
    if (value !== undefined && value.length > 0 && !value.startsWith("--")) {
      roots.push(path.resolve(workspaceRoot, value));
      if (token === "--plugin-dir") index += 1;
    }
  }
  return [...new Set(roots)];
}

export function expandBackendModelArgument(launchArgs: readonly string[]): readonly string[] {
  const args = splitBackendAndModelFlags(launchArgs);
  if (args.includes("--backend") || args.some((arg) => arg.startsWith("--backend="))) {
    return args;
  }
  const index = args.indexOf("--model");
  const value = index >= 0 ? args[index + 1] : undefined;
  // The echo model needs no backend, so a backend saved in the chat config must not answer (and bill) for it.
  if (value === "echo") return [...args.slice(0, index), "--backend", "echo", ...args.slice(index)];
  const match = value === undefined ? null : /^([A-Za-z0-9._-]+):(\S.*)$/u.exec(value);
  if (match === null || chatProviderCatalogEntryForBackend(match[1]) === undefined) {
    return args;
  }
  return [...args.slice(0, index), "--backend", match[1]!, "--model", match[2]!, ...args.slice(index + 2)];
}

/** `--backend=<name>` and `--model=<id>` as two arguments: chat accepted the one-word form at launch and then read neither. */
export function splitBackendAndModelFlags(args: readonly string[]): readonly string[] {
  if (!args.some((arg) => /^--(?:backend|model)=/u.test(arg))) return args;
  const end = args.indexOf("--");
  return args.flatMap((token, index) => {
    const inline = end >= 0 && index >= end ? null : /^(--backend|--model)=(.*\S.*)$/su.exec(token);
    return inline === null ? [token] : [inline[1]!, inline[2]!];
  });
}

interface JoinedFlagValue { readonly flag: string; readonly value: string; /** Two words give the flag too, and they win. */ readonly twice: boolean }

/**
 * Flags a script's chat accepted and ignored in the joined form up to 1.9, so `--max-turns=--json` ran. Every other flag was read or
 * refused in that form, so a value of theirs that starts with `-` stays as typed: as a word of its own some readers skip it,
 * and `--sandbox-network=-1` would protect nothing instead of being refused. A new flag stays off this list.
 */
const JOINED_IGNORED_BEFORE: ReadonlySet<string> = new Set([
  "--backend", "--model", "--session", "--workspace", "--project", "--workspace-id", "--memory-store", "--session-store",
  "--learning", "--max-retries", "--max-turns", "--token-budget", "--cost-budget-usd", "--trust-directory", "--forged-tool-store",
  "--mcp", "--workspace-server", "--workspace-server-url", "--workspace-server-api-key-env", "--workspace-api-key-env",
  "--server-api-key-env", "--brain-dir", "--context-repair-policy-record-store", "--context-store", "--org", "--atif-path",
  "--effort", "--reasoning-effort", "--context-window", "--max-output-tokens",
]);

/** The flag and value of a `--flag=value` token, or undefined when it stays as typed: an empty value, or a flag 1.9 did not ignore, given twice or with a value that starts with `-`. */
function joinedFlagValue(flags: readonly string[], token: string): JoinedFlagValue | undefined {
  const match = /^(--[a-z-]+)=(.*\S.*)$/su.exec(token);
  if (match === null || !chatLaunchFlagTakesValue(match[1]!, CHAT_TUI_VALUE_FLAGS)) return undefined;
  const joined = { flag: match[1]!, value: match[2]!, twice: flags.includes(match[1]!) };
  return !JOINED_IGNORED_BEFORE.has(joined.flag) && (joined.twice || joined.value.startsWith("-")) ? undefined : joined;
}

const isWhole = (value: string): boolean => Number.isSafeInteger(Number(value)) && Number(value) >= 1;
const isAboveZero = (value: string): boolean => Number.isFinite(Number(value)) && Number(value) > 0;
const WHOLE = [isWhole, "it takes a whole number of 1 or more", "=<n>"] as const;
const ABOVE_ZERO = [isAboveZero, "it takes a number above 0", "=<n>"] as const;
const FILE = [canHoldFile, "that file cannot be written", "=<file>"] as const;
const TWO_WORDS = "chat reads this flag in two words only";

/** True when `value` is no folder and the folder that is to hold it (or the first one above it that exists) can be written. */
function canHoldFile(value: string): boolean {
  try {
    const file = path.resolve(value);
    if (existsSync(file) && statSync(file).isDirectory()) return false;
    let folder = path.dirname(file);
    while (!existsSync(folder)) folder = path.dirname(folder);
    accessSync(folder, constants.W_OK);
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/** True when the file reads as the store its name says: a SQLite database, else JSON. A broken one ends the first turn. */
function readsAsStore(value: string): boolean {
  try {
    const text = readFileSync(value, "latin1");
    if ([".sqlite", ".sqlite3", ".db"].includes(path.extname(value).toLowerCase())) return text === "" || text.startsWith("SQLite format 3");
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** What each flag needs of a joined value: the check, why a value is left out, and how to write it. */
const JOINED_VALUE_RULES = new Map<string, readonly [usable: (value: string) => boolean, why: string, form: string]>([
  ["--max-turns", WHOLE], ["--context-window", WHOLE],
  ["--token-budget", ABOVE_ZERO], ["--cost-budget-usd", ABOVE_ZERO],
  ["--max-retries", [(value) => Number.isFinite(Number(value)) && Number(value) >= 0, "it takes a number of 0 or more", "=<n>"]],
  ["--memory-store", FILE], ["--session-store", FILE], ["--atif-path", FILE],
  ["--context-store", [(value) => canHoldFile(value) && (!existsSync(value) || readsAsStore(value)), "that file cannot be read or written as a store", "=<file>"]],
  ["--context-repair-policy-record-store", [readsAsStore, "that file does not exist or is no store", "=<file>"]],
  // The first two open another folder, or load tools; a vendor refuses the others when the model does not take them, and
  // the model is not known here. Only the two-word form, which chat always read, does that.
  ["--workspace", [() => false, TWO_WORDS, " <dir>"]], ["--forged-tool-store", [() => false, TWO_WORDS, " <file>"]],
  ["--effort", [() => false, TWO_WORDS, " <level>"]], ["--reasoning-effort", [() => false, TWO_WORDS, " <level>"]],
  ["--max-output-tokens", [() => false, TWO_WORDS, " <n>"]],
]);

function flagValueLeftOut(joined: JoinedFlagValue): { readonly why: string; readonly form: string } | undefined {
  const rule = JOINED_VALUE_RULES.get(joined.flag);
  if (joined.value.startsWith("-")) return { why: "its value reads as another flag", form: `${joined.flag}${rule?.[2] ?? "=<value>"}` };
  return rule === undefined || rule[0](joined.value) ? undefined : { why: rule[1], form: `${joined.flag}${rule[2]}` };
}

/**
 * One stderr line for each `--flag=value` this launch does not use: a value {@link separateFlagValues} takes out, and a
 * switch, which chat reads without a value only (`--preaction-deny=true` protects nothing). The value is not repeated.
 */
export function flagsLeftOutLines(args: readonly string[], workspace: string): readonly string[] {
  const { flags } = splitAtPromptText(args);
  return flags.flatMap((token) => {
    if (isBlankContinue(token)) return ["omega chat: --continue=<title> was left out: its title is empty. Write --continue for the last session.\n"];
    const name = token.slice(0, Math.max(token.indexOf("="), 0));
    if (CHAT_TUI_BOOL_FLAGS.includes(name) && name !== "--continue" && !flags.includes(name)) {
      return regExpTest(/=(?:false|0|no|off)$/iu, token) ? [] : [`omega chat: ${name}=<value> is not on: this flag takes no value. Write ${name}.\n`];
    }
    const joined = joinedFlagValue(flags, token);
    const left = joined === undefined || joined.twice ? undefined : flagValueLeftOut(joined);
    if (left === undefined) return [];
    const folder = name === "--workspace" ? ` This chat works in ${workspace}.` : "";
    return [`omega chat: ${name}=<value> was left out: ${left.why}.${folder} Write ${left.form}.\n`];
  });
}

/** `--continue=` with no title, which up to 1.9 did not open the last session as `--continue` does. */
function isBlankContinue(token: string): boolean {
  return token.startsWith("--continue=") && token.trim() === "--continue=";
}

/** `--session=<id>` out of the arguments, and whether `--continue=<title>` is there: chat uses each only when it names a saved session. */
export function joinedSession(args: readonly string[]): { readonly args: readonly string[]; readonly id?: string; readonly titled: boolean } {
  const token = args.includes("--session") ? undefined : args.find((arg) => joinedFlagValue(args, arg)?.flag === "--session");
  const titled = args.some((arg) => arg.startsWith("--continue=") && arg.slice("--continue=".length).trim() !== "");
  return token === undefined ? { args, titled } : { args: args.filter((arg) => !arg.startsWith("--session=")), id: joinedFlagValue(args, token)!.value.trim(), titled };
}

export const JOINED_SESSION_LEFT_OUT =
  "omega chat: --session=<id> was left out: no saved session of this project has that id, or --continue is there too. Write --session <id>.\n";
export const JOINED_TITLE_LEFT_OUT = "omega chat: --continue=<title> was left out, so this is a new session:";

// Imported last (imports are hoisted) so the line numbers above are unchanged.
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { regExpTest } from "../own-fields.js";
