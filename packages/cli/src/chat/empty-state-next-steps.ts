/**
 * GATE-RW-205 (QA-0286) — the next step an idle/empty-state control receipt owes the user.
 *
 * The acceptance is "commands report WHY no action is possible AND give next steps". /verify and
 * /eval already do both — /verify prints an ordered `next:` chain (verification-surface.ts), /eval
 * prints its syntax plus "ask something first". /redo, /undo, /side and /stop printed only the why.
 * They now share this table so the four receipts read the same way and can be checked in one place.
 *
 * Every command named below is a real slash command (command-palette.ts / tui/slash.ts) and does
 * what the chain says it does. A step that is not a command is written as `Ask: …` — the same
 * convention dogfood-surface.ts uses inside its in-chat script chain — so the receipt never
 * implies a command exists that does not.
 */

/** The controls whose empty state this table covers. */
export type ChatEmptyStateControl = "undo" | "redo" | "side" | "stop";

export interface ChatEmptyStateReceipt {
  /** Why the control cannot act. Kept verbatim from the pre-existing receipts so nothing regresses. */
  readonly why: string;
  /** Ordered steps that take the user from this empty state to a state where the control does something. */
  readonly next: readonly string[];
}

export const CHAT_EMPTY_STATE_RECEIPTS: Readonly<Record<ChatEmptyStateControl, ChatEmptyStateReceipt>> = {
  undo: {
    why: "nothing to undo (no edits applied this session).",
    next: ["/diff to check workspace changes", "ask Omega to edit a file"]
  },
  redo: {
    why: "nothing to redo (no undone edits this session).",
    next: ["/diff to check workspace changes", "/undo after an edit"]
  },
  side: {
    why: "No side-channel notes are active.",
    next: ["/side <note> to add one", "/side clear to reset"]
  },
  stop: {
    why: "no active turn to stop.",
    next: ["/tasks to check background work", "/continue to resume a session"]
  }
} as const;

export function formatChatEmptyStateReceipt(
  control: ChatEmptyStateControl,
  indent = "",
  options: { readonly chatOnly?: boolean } = {}
): string {
  const receipt = CHAT_EMPTY_STATE_RECEIPTS[control];
  if (options.chatOnly === true && (control === "undo" || control === "redo")) {
    return [
      `${indent}${receipt.why}`,
      `${indent}Note: file edits and /${control} require a tool-capable backend (/login or omega code-worker).`
    ].join("\n");
  }
  return `${indent}${receipt.why}\n${indent}next: ${receipt.next.join(" · ")}`;
}
