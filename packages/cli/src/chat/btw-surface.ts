import type { Message } from "@omega/core";
import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

export interface BtwSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly getHistory: () => readonly Message[];
  readonly askSideQuestion: (
    question: string,
    historySnapshot: readonly Message[],
  ) => Promise<string>;
}

/**
 * Isolated side question (`/btw <question>`): answers using a read-only snapshot of the current
 * conversation context and NEVER appends the question or reply to the main session history.
 * Persistent turn instructions stay on `/side <note>`.
 */
export function createBtwSlashCommand<Ctx>(input: BtwSlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/btw",
    summary:
      "ask an isolated side question without adding to main history — /btw <question> (use /side <note> for persistent notes)",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/btw",
    run: async (line) => {
      const trimmed = line.trim();
      const raw = trimmed.slice("/btw".length).trim();
      const json = input.json || /(?:^|\s)--json(?:\s|$)/.test(raw);
      const question = raw.replace(/(?:^|\s)--json(?=\s|$)/g, " ").trim();
      if (question.length === 0) {
        if (json) {
          writeOut(
            input.io,
            `${JSON.stringify({ btw: { ok: false, error: "missing_question", hint: "/btw <question> (persistent instructions: /side <note>)" } })}\n`,
          );
        } else {
          writeOut(
            input.io,
            "\n  usage: /btw <question> — asks a one-off side question without modifying main history.\n  For a persistent side-channel instruction carried into future turns, use /side <note>.\n",
          );
        }
        return;
      }
      // Snapshot the current conversation read-only so main history is guaranteed untouched.
      const snapshot: readonly Message[] = input.getHistory().map((msg) => ({ ...msg }));
      const answer = await input.askSideQuestion(question, snapshot);
      if (json) {
        writeOut(
          input.io,
          `${JSON.stringify({ btw: { ok: true, isolated: true, persistedToHistory: false, question, answer } })}\n`,
        );
      } else {
        writeOut(input.io, `\n  [btw — isolated, not saved to history]\n  ${answer}\n`);
      }
    },
  };
}

export interface StashEntry {
  readonly id: string;
  readonly name?: string;
  readonly text: string;
  readonly savedAt: string;
}

export interface StashSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly entries?: StashEntry[];
  readonly now?: () => Date;
}

/** Lightweight draft prompt stash (`/stash [save <text>|pop|list|clear]`). */
export function createStashSlashCommand<Ctx>(input: StashSlashCommandInput): ChatSlashCommand<Ctx> {
  const entries: StashEntry[] = input.entries ?? [];
  const now = input.now ?? (() => new Date());
  return {
    name: "/stash",
    summary:
      "stash or restore an unfinished prompt draft — /stash save <text> | pop | list | clear",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/stash",
    run: (line) => {
      const raw = line.trim().slice("/stash".length).trim();
      const json = input.json || /(?:^|\s)--json(?:\s|$)/.test(raw);
      const cleaned = raw.replace(/(?:^|\s)--json(?=\s|$)/g, " ").trim();
      const spaceIdx = cleaned.indexOf(" ");
      const verb = (spaceIdx === -1 ? cleaned : cleaned.slice(0, spaceIdx)).toLowerCase() || "list";
      const rest = spaceIdx === -1 ? "" : cleaned.slice(spaceIdx + 1).trim();

      if (verb === "save" || verb === "push") {
        if (!rest) {
          writeOut(
            input.io,
            json
              ? `${JSON.stringify({ stash: { ok: false, error: "empty_draft" } })}\n`
              : "\n  usage: /stash save <draft text>\n",
          );
          return;
        }
        const entry: StashEntry = {
          id: `stash-${entries.length + 1}`,
          text: rest,
          savedAt: now().toISOString(),
        };
        entries.push(entry);
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ stash: { ok: true, action: "saved", entry, count: entries.length } })}\n`
            : `\n  Stashed draft ${entry.id} (${entries.length} saved).\n`,
        );
        return;
      }
      if (verb === "pop") {
        const popped = entries.pop();
        if (!popped) {
          writeOut(
            input.io,
            json
              ? `${JSON.stringify({ stash: { ok: false, action: "pop", empty: true } })}\n`
              : "\n  Prompt stash is empty.\n",
          );
          return;
        }
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ stash: { ok: true, action: "popped", entry: popped, remaining: entries.length } })}\n`
            : `\n  Restored ${popped.id}:\n  ${popped.text}\n`,
        );
        return;
      }
      if (verb === "clear") {
        const cleared = entries.splice(0).length;
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ stash: { ok: true, action: "cleared", cleared } })}\n`
            : `\n  Cleared ${cleared} stashed draft(s).\n`,
        );
        return;
      }
      if (json) {
        writeOut(input.io, `${JSON.stringify({ stash: { ok: true, action: "list", entries } })}\n`);
        return;
      }
      if (entries.length === 0) {
        writeOut(input.io, "\n  Prompt stash is empty. Save a draft with /stash save <text>.\n");
        return;
      }
      writeOut(
        input.io,
        `\n  Stashed drafts (${entries.length}):\n${entries.map((e) => `    ${e.id}  ${e.text}`).join("\n")}\n`,
      );
    },
  };
}
