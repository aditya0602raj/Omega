/**
 * Commands that open a form, a card or a sign-in, and the text that comes together with them.
 *
 * A form is on screen once React has drawn it, and the keys pressed after that are for it. What was typed before
 * that is for nobody yet, so the box takes nothing more after such a command until the App has seen what the command
 * did ({@link createFormInputHold}). Then it goes to the box, and no Enter that came with it sends it. Text with the
 * shape of a key goes to no box ({@link holdsKey}). In a terminal that is not known to mark pastes the lines wait in
 * the box; there the box ends with the command ({@link cutAfterFormCommand}).
 */

import { hasSecretShape } from "../../environment-variable-name.js";
import { CONSENT_SHORTCUT_ARM_MS } from "./consent-gesture.js";
import { afterWaitingKeys, createReadingClock } from "./reading-clock.js";
import { resolveTuiSlash, type TuiSlashAction } from "./slash.js";
import { terminalInputCount } from "./terminal-input-guard.js";

/** `opens`: it can open a form, maybe after a while. `may-open`: it opens one at once, or none. */
export type FormOpening = "opens" | "may-open";

type Kind = TuiSlashAction["kind"];
/** `secret`: like `opens`, and what it asks for can be a secret. `may-ask-secret`: the same for `may-open`. */
type Opening = FormOpening | "secret" | "may-ask-secret" | undefined;
type Rule<K extends Kind> =
  Opening | ((action: Extract<TuiSlashAction, { readonly kind: K }>) => Opening);

const withoutName = (action: { readonly name?: string }): Opening =>
  action.name === undefined ? "opens" : undefined;

/** Backend commands that ask for a line of text in the chat (`withControlPrompt`). */
const askingBackendCommand = (name: string, argument: string | undefined): Opening => {
  if (name === "/setup" || name === "/onboarding") return "secret";
  if (name === "/connect" && argument !== undefined) return "secret";
  return name === "/cd" ? "opens" : undefined;
};

/** Every command of the full-screen chat. A new one does not compile until it is said here what it opens. */
const OPENS: { readonly [K in Kind]: Rule<K> } = {
  // A model whose provider has no key yet opens the key field.
  modelPicker: (action) => (action.query === undefined ? "secret" : "may-ask-secret"),
  modelRegistry: "may-ask-secret",
  onboarding: "secret",
  sessions: "opens",
  manage: "opens",
  continueTurn: "opens",
  theme: withoutName,
  skin: withoutName,
  indicator: withoutName,
  processes: "opens",
  login: "secret",
  credits: "opens",
  subscribe: "opens",
  migrate: "opens",
  tools: "opens",
  mcpAdd: "secret",
  mcpTools: "opens",
  logout: "opens",
  mcpKey: "secret",
  secret: "secret",
  trust: (action) => (action.reset === true ? undefined : "opens"),
  passthrough: ({ text }) => {
    const [name = "", argument] = text.trim().toLowerCase().split(/\s+/u);
    return askingBackendCommand(name, argument);
  },
  help: undefined,
  features: undefined,
  clear: undefined,
  newSession: undefined,
  exit: undefined,
  interrupt: undefined,
  verbosity: undefined,
  verbosityStatus: undefined,
  focus: undefined,
  resumeSession: undefined,
  transcriptRewrite: undefined,
  keys: undefined,
  vim: undefined,
  hardwareCursor: undefined,
  motion: undefined,
  access: undefined,
  accessStatus: undefined,
  keymapConfig: undefined,
  workflowMode: undefined,
  societyMode: undefined,
  talk: undefined,
  memory: undefined,
  memorySearch: undefined,
  remember: undefined,
  forget: undefined,
  correction: undefined,
  skills: undefined,
  societyConfig: undefined,
  societyMemberCopies: undefined,
  overview: undefined,
  mode: undefined,
  browserMode: undefined,
  mcpReconnect: undefined,
  mcpToggle: undefined,
  mcpTrust: undefined,
  schedule: undefined,
  import: undefined,
  diff: undefined,
  undo: undefined,
  redo: undefined,
  usage: undefined,
};

function openingOf(line: string): Opening {
  if (!line.trimStart().startsWith("/")) return undefined;
  const action = resolveTuiSlash(line);
  const rule = OPENS[action.kind] as Rule<never>;
  return typeof rule === "function" ? (rule as (action: TuiSlashAction) => Opening)(action) : rule;
}

/** Can this line, sent from the message box, open a form? */
export function formOpening(line: string): FormOpening | undefined {
  const opening = openingOf(line);
  if (opening === "secret") return "opens";
  return opening === "may-ask-secret" ? "may-open" : opening;
}

/** The commands after which text waits for a second Enter ({@link EarlyText}); their other names count too. */
export function waitsForSecondEnter(line: string): boolean {
  if (!line.trimStart().startsWith("/")) return false;
  const action = resolveTuiSlash(line);
  if (action.kind === "passthrough") return /^\/setup(?:\s|$)/iu.test(action.text.trim());
  return action.kind === "login" || action.kind === "tools";
}

/** Can this line lead to a question whose answer is a secret? */
export function asksForSecret(line: string): boolean {
  const opening = openingOf(line);
  return opening === "secret" || opening === "may-ask-secret";
}

const KEY_START = /^(?:sk|pk|rk|whsec|ghp|gho|glpat|hf|gsk|xai|nvapi|csk|fw|tvly|r8|pplx)[-_]/iu;
/** A key can look like these too. Alone it counts as one; in a sentence it is a session, a commit or a trace. */
const ID = /^(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{32,40})$/iu;
/** The same while it is still being typed: a commit has up to 40 characters, and a run's id begins with the time. */
const PART_OF_ID = /^(?:[\da-f]{1,40}|0[\dA-HJKMNP-TV-Z]{1,25})$/u;

function changes(run: string, classes: readonly RegExp[]): number {
  const kinds = Array.from(run, (char) => classes.findIndex((one) => one.test(char)));
  return kinds.filter((kind, at) => at > 0 && kind !== kinds[at - 1]).length;
}

/** Letters and digits in an order that no word, name or date has. */
function isRandom(run: string, least: number): boolean {
  if (run.length < least || !/\d/u.test(run) || !/[A-Za-z]/u.test(run)) return false;
  if (PART_OF_ID.test(run)) return false;
  if (changes(run, [/\d/u]) >= 4) return true;
  return run.length >= 20 && changes(run, [/\d/u, /[a-z]/u, /[A-Z]/u]) / run.length >= 0.42;
}

/**
 * Is something with the shape of a key in `text`? A path, a link, a branch, a commit in a sentence and a long word are none.
 */
export function holdsKey(text: string): boolean {
  if (text.trim() === "") return false;
  if (ID.test(text.trim()) || hasSecretShape(text)) return true;
  return text.split(/\s+/u).some((word) => {
    if (word.includes("://")) return false;
    // A path has a slash as well; a key with one is 40 characters of base64.
    if (word.includes("/"))
      return /^[\w/+]{40}$/u.test(word) && isRandom(word.replace(/\W/gu, ""), 30);
    const runs = word.split(/[^A-Za-z\d]+/u);
    return runs.some((run) => isRandom(run, KEY_START.test(word) ? 12 : 16));
  });
}

/**
 * How long nothing may be read after a drawing before the box takes text again (ms). A form can close, or show the
 * next one, while the text that came with the command is still being read.
 */
export const FORM_QUIET_MS = 100;

/**
 * Wait {@link FORM_QUIET_MS}, then read what waits in the terminal. `quiet` runs when no key came in all that time,
 * `more` when one did. A slow drawing makes both later, and changes nothing else. Returns how to stop it.
 */
export function afterQuietInput(more: () => void, quiet: () => void): () => void {
  const before = terminalInputCount();
  let stopReading = (): void => undefined;
  const timer = setTimeout(() => {
    stopReading = afterWaitingKeys(() => (terminalInputCount() === before ? quiet() : more()));
  }, FORM_QUIET_MS);
  return () => {
    clearTimeout(timer);
    stopReading();
  };
}

/** What the chat says about text that it did not take. It never repeats the text. */
export const FORM_TEXT_DROPPED =
  "Text that followed a command that can open a form was not used. Type it again.";

/** What the chat says about text that was typed before a card came, and is in the message box now. */
export const FORM_TEXT_KEPT =
  "What you typed right after the command is in the message box. It was not sent.";

/** What the chat says when Enter did not send the text that came right after a command. */
export const EARLY_TEXT_KEPT =
  "Not sent: this was typed right after the command. Press Enter again to send it.";

/**
 * Text that comes right after a command that can open a form, when no form is there to take it. All of it is in the
 * box, and an Enter that came with it does not send it. After some commands ({@link waitsForSecondEnter}) this goes on
 * for {@link CONSENT_SHORTCUT_ARM_MS} of reading time, and what was typed in that time takes a second Enter later. A
 * draft that is not changed in that time is sent as always.
 */
export interface EarlyText {
  /** The command has been drawn, and no form is open. `kept` puts what came since then into the box. */
  readonly start: (secondEnter: boolean, kept: readonly (() => void)[]) => void;
  /** What was typed before a card came is in the box now. `secondEnter`: Enter does not send it the first time. */
  readonly keptBefore: (secondEnter: boolean) => void;
  /** The person changed the draft from `before`. */
  readonly edited: (draft: string, before: string) => void;
  /** Does this Enter leave the draft in the box? Never for a command. */
  readonly holds: (draft: string) => boolean;
}

/** `onKept` runs when Enter did not send, once for all of them in that time. */
export function createEarlyText(onKept: () => void): EarlyText {
  const clock = createReadingClock(CONSENT_SHORTCUT_ARM_MS);
  let waits = false; // the command is one of those after which it goes on
  let replaying = false; // `kept` runs
  const counting = (): boolean => replaying || (waits && clock.counting());
  let early = false; // some of the draft was typed in that time
  let refused = false; // and Enter was pressed on it
  let told = false;
  return {
    start(secondEnter, kept) {
      early = false;
      refused = false;
      told = false;
      waits = secondEnter;
      if (waits) clock.restart();
      replaying = true;
      for (const again of kept) again();
      replaying = false;
      early &&= waits;
    },
    keptBefore(secondEnter) {
      early = secondEnter;
      refused = false;
    },
    edited(draft, before) {
      const now = counting();
      early = draft.trim() !== "" && ((early && before.trim() !== "") || now);
      if (now) refused = false;
    },
    holds(draft) {
      if (!early || draft.trim() === "" || draft.trimStart().startsWith("/")) return false;
      const now = counting();
      if (!now && refused) return false;
      if (now) refused = true;
      else
        setImmediate(() => {
          early = false; // another Enter of the same read does not send it either
        });
      if (!told || !now) onKept();
      told = true;
      return true;
    },
  };
}

/**
 * The part of `text` the box may take when it is put behind `before`: up to and with the first line that
 * can open a form. `undefined` when no line with a line break after it can, and the box takes all of it.
 */
export function cutAfterFormCommand(
  before: string,
  text: string,
  opens: (line: string) => boolean,
): string | undefined {
  const typed = before.slice(before.lastIndexOf("\n") + 1);
  let start = 0;
  for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
    if (opens(`${start === 0 ? typed : ""}${text.slice(start, end)}`)) return text.slice(0, end);
    start = end + 1;
  }
  return undefined;
}

/** What the message box asks before it takes a key. */
export interface InputHold {
  readonly active: () => boolean;
  /**
   * Keep one piece of input out of the box. `again` gives it to the box later, as it was typed; input that a card got has
   * none. `text` is what it adds to a draft: "\n" for Enter, {@link ERASED} for Backspace, "" for any other key.
   * Returns a line to show, if any.
   */
  readonly add: (again: (() => void) | undefined, text: string) => string | undefined;
  /**
   * The box holds `before`, and `after` with the next piece. True when that is a key that was typed early: then the box
   * has to be emptied, and this is `active` until the rest of the key has been read. `at` a card the command may still
   * ask for it; a key form asks for one without a command too.
   */
  readonly refusesKey: (before: string, after: string, at?: "card" | "key form") => boolean;
}

/** Backspace, in the `text` of {@link InputHold.add}. */
export const ERASED = "\b";

export interface FormInputHold extends InputHold {
  /** `command`, which can open a form, was sent; the box takes nothing more until {@link end}. */
  readonly start: (opening: FormOpening, command: string) => void;
  /** Something else was sent: the command before it asks for nothing more. */
  readonly forget: () => void;
  readonly opening: () => FormOpening | undefined;
  /** What is on screen now. */
  readonly drawn: (formOpen: boolean) => void;
  /** A key is being read, and more of it can come: it is too early for {@link end}. */
  readonly readsKey: () => boolean;
  readonly wasOpen: () => boolean;
  /**
   * Everything that was kept, for the box. `again` when no form was in between: the box takes it as it was typed. Else it
   * is `text`. `dropped`: there was more, which has the shape of a key, or came in one piece with a command that asks
   * for a secret.
   */
  readonly end: () => {
    readonly again: readonly (() => void)[];
    readonly text: string;
    readonly dropped: boolean;
    /** Does `text` wait for a second Enter? */
    readonly textWaits: boolean;
    /** {@link waitsForSecondEnter} */
    readonly secondEnter: boolean;
  };
}

interface KeptInput {
  readonly again: (() => void) | undefined;
  readonly text: string;
}

/** What the pieces make together. Empty when there is only white space. */
function typedText(pieces: readonly KeptInput[]): string {
  let text = "";
  for (const piece of pieces)
    text = piece.text === ERASED ? Array.from(text).slice(0, -1).join("") : text + piece.text;
  return text.trim() === "" ? "" : text.replace(/^\n+/u, "");
}

/** `onKey` runs when {@link InputHold.refusesKey} has refused one: {@link FormInputHold.end} is due again. */
export function createFormInputHold(onKey: () => void = () => undefined): FormInputHold {
  const clock = createReadingClock(CONSENT_SHORTCUT_ARM_MS);
  const nextOfKey = createReadingClock(CONSENT_SHORTCUT_ARM_MS);
  let opening: FormOpening | undefined;
  let kept: KeptInput[] = [];
  let secondEnter = false;
  let secret = false;
  let opened = false;
  let open = false;
  let aroundForm = false; // some of `kept` was typed before the form, or at it
  let dropped = false;
  let refusing = false; // a key is being read; no part of it is kept
  let early = false; // the draft was begun while the command could still ask for a key
  /** What the form asks for is a secret of any shape. A line of one word that was pasted can be it; a sentence is not. */
  const holdsPastedWord = (): boolean => {
    if (!secret) return false;
    let line = "";
    let pasted = false;
    for (const { text } of [...kept, { text: "\n" }]) {
      const parts = text.split("\n");
      for (const [at, part] of parts.entries()) {
        if (at > 0) {
          if (pasted && /^\S{4,}$/u.test(line.trim())) return true;
          line = "";
          pasted = false;
        }
        line = typedText([
          { again: undefined, text: line },
          { again: undefined, text: part },
        ]);
        if (Array.from(part.trim()).length > 1) pasted = true;
      }
    }
    return false;
  };
  return {
    active: () => opening !== undefined,
    refusesKey(before, after, at) {
      if (opening !== undefined || !(secret || secondEnter || at === "key form")) return false;
      if (at === "key form") secret = true;
      if (at !== undefined || clock.counting()) early = true;
      else if (before.trim() === "") early = false;
      if (!early || !holdsKey(after)) return false;
      opening = "opens";
      refusing = true;
      nextOfKey.restart();
      onKey();
      return true;
    },
    add(again, text) {
      if (refusing) {
        if (text.includes("\n")) nextOfKey.stop();
        else nextOfKey.restart();
        return undefined;
      }
      kept.push({ again, text });
      if (again === undefined) aroundForm = true;
      return undefined;
    },
    start(next, command) {
      opening = next;
      secondEnter = waitsForSecondEnter(command);
      secret = asksForSecret(command);
      early = false;
      clock.stop();
    },
    forget() {
      if (opening !== undefined) return;
      secondEnter = false;
      secret = false;
      early = false;
    },
    opening: () => opening,
    drawn(formOpen) {
      open = formOpen;
      if (!formOpen || opened) return;
      opened = true;
      if (typedText(kept) === "") kept = [];
      else aroundForm = true;
    },
    wasOpen: () => opened,
    readsKey() {
      if (!refusing && holdsKey(typedText(kept))) {
        refusing = true;
        if (kept.at(-1)?.text !== "\n") nextOfKey.restart();
      }
      return refusing && nextOfKey.counting();
    },
    end() {
      if (refusing || holdsKey(typedText(kept)) || ((open || aroundForm) && holdsPastedWord())) {
        dropped = true;
        kept = [];
      }
      const asText = open || aroundForm;
      const held = {
        again: asText ? [] : kept.flatMap(({ again }) => again ?? []),
        text: asText ? typedText(kept) : "",
        dropped,
        textWaits: secondEnter || secret,
        secondEnter,
      };
      clock.restart();
      nextOfKey.stop();
      opening = undefined;
      refusing = false;
      kept = [];
      opened = false;
      open = false;
      aroundForm = false;
      dropped = false;
      return held;
    },
  };
}
