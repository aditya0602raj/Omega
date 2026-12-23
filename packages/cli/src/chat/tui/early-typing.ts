/**
 * What a person types while Omega starts. The terminal holds those keys until something reads them,
 * and the first reader is the background query (terminal-background.ts), which wants only the
 * terminal's own replies. This module turns the rest into the chat's first draft and messages.
 */

/** One OSC, CSI or function-key sequence, finished or cut off at the end of the text: a reply or a key, not text. */
const ESCAPE_SEQUENCE =
  /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*(?:[@-~]|$)|O[P-S]|$)/g;

/** A slash command. A path such as `/usr/bin/env` is not one. */
const COMMAND_LINE = /^\/[a-z][a-z0-9-]*(?:\s|$)/i;

/** The bytes read before the chat opened (as latin1, one character per byte), and the props they become. */
export interface EarlyTyping {
  readonly add: (bytes: string) => void;
  /**
   * `cardOpens`: the chat opens on the trust card or on setup. An Enter typed before the card was on
   * screen answers nothing and sends nothing, so all of the text waits in the message box.
   */
  readonly props: (cardOpens: boolean) => EarlyTypingProps;
}

export interface EarlyTypingProps {
  readonly initialDraft?: string;
  readonly initialSubmits?: readonly { readonly text: string }[];
}

export function createEarlyTyping(): EarlyTyping {
  let bytes = "";
  return {
    add: (more) => {
      bytes += more;
    },
    props: (cardOpens) => earlyTypingProps(bytes, cardOpens),
  };
}

/** Replay the typed keys as a line editor would: Enter ends a line, Backspace, Ctrl-U and Ctrl-C take text back. */
function typedLines(bytes: string): { readonly sent: readonly string[]; readonly open: string } {
  const text = Buffer.from(bytes, "latin1")
    .toString("utf8")
    .replace(ESCAPE_SEQUENCE, "")
    .replace(/\uFFFD+$/, "") // a character whose last bytes had not arrived yet
    .replace(/\r\n/g, "\n");
  let sent: string[] = [];
  let open: string[] = [];
  for (const char of text) {
    if (char === "\r" || char === "\n") {
      sent.push(open.join(""));
      open = [];
    } else if (char === "\x7f" || char === "\b") {
      open.pop();
    } else if (char === "\x15") {
      open = [];
    } else if (char === "\x03") {
      sent = [];
      open = [];
    } else if (char >= " ") {
      open.push(char);
    }
  }
  return { sent, open: open.join("") };
}

/** What was typed before a card opened waits in the message box as one text, sent lines included: none of it goes out. */
export function heldTyping(sent: readonly string[], open: string): EarlyTypingProps {
  const draft = [...sent, open].join("\n").replace(/^\n+|\n+$/g, "");
  return draft.trim().length > 0 ? { initialDraft: draft } : {};
}

/**
 * A line ended with Enter is sent as soon as the chat is ready, as it is when typed into the open
 * chat. Several lines of prose are most likely one paste: they wait in the message box as one text,
 * instead of going out as one message a line.
 */
export function earlyTypingProps(bytes: string, cardOpens: boolean): EarlyTypingProps {
  const { sent, open } = typedLines(bytes);
  if (cardOpens) return heldTyping(sent, open);
  let commands = 0;
  while (commands < sent.length && COMMAND_LINE.test(sent[commands]!)) commands += 1;
  const rest = sent.slice(commands);
  const sendRest = rest.filter((line) => line.trim().length > 0).length === 1;
  const submits = (sendRest ? sent : sent.slice(0, commands)).filter(
    (line) => line.trim().length > 0,
  );
  return {
    ...heldTyping(sendRest ? [] : rest, open),
    ...(submits.length > 0 ? { initialSubmits: submits.map((text) => ({ text })) } : {}),
  };
}
