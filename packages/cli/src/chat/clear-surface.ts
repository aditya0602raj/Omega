import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import {
  formatChatResetOutcomeLines,
  chatResetOutcomeJson,
  type NewChatResetTarget
} from "./new-chat-reset-copy.js";
import { clearScopeNote, TRANSCRIPT_DELETE_COMMAND } from "./transcript-deletion-copy.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";
import {
  buildWorkflowCockpitSummary,
  formatWorkflowCockpitSummary,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";

const CLEAR_PROTOCOL = "omega-chat-clear/v0";

export interface ClearSessionMemoryOutcome {
  readonly deletedCount: number;
  readonly verifiedCount: number;
  readonly failedCount: number;
  readonly recallExcludedSessionId?: string;
  readonly recallExcludedAt?: string;
  readonly partial: boolean;
}

export interface ClearSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly isTty: boolean;
  /** Returns where the reset landed so the receipt can describe the real outcome. */
  readonly resetChat: () => Promise<NewChatResetTarget | void>;
  /** Deletes originating session-scope memories and stamps recallExcludedAt on the session record. */
  readonly clearSessionMemory?: () => Promise<ClearSessionMemoryOutcome>;
  readonly getLastWorkflowReceipt?: () => ChatWorkflowTurnReceipt | undefined;
}

export function createClearSlashCommand<Ctx>(input: ClearSlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/clear",
    aliases: ["/cls"],
    summary: "clear chat context; use /cls or /clear screen for screen-only clearing",
    source: "builtin",
    acceptsArgs: true,
    match: (line) => ["/clear", "/cls"].includes(slashToken(line)),
    run: async (line) => {
      const parsed = parseClearArgs(line, input.json);
      if (!parsed.ok) {
        writeOut(input.io, formatClearArgumentError(line, parsed.token, parsed.args, parsed.json));
        return;
      }
      const workflowReceipt = input.getLastWorkflowReceipt?.();
      const workflow = workflowReceipt !== undefined
        ? buildWorkflowCockpitSummary(workflowReceipt)
        : undefined;
      if (parsed.mode === "chat") {
        const memoryOutcome = input.clearSessionMemory !== undefined
          ? await input.clearSessionMemory()
          : undefined;
        const reset = (await input.resetChat()) ?? undefined;
        writeOut(input.io, formatClearChatReceipt(parsed.json, workflow, reset, memoryOutcome));
        return;
      }
      if (parsed.json) {
        writeOut(input.io, formatClearScreenReceipt(true, workflow));
        return;
      }
      if (input.isTty) {
        writeOut(input.io, "\x1b[2J\x1b[3J\x1b[H");
      }
      writeOut(input.io, formatClearScreenReceipt(false, workflow));
    }
  };
}

function parseClearArgs(
  line: string,
  globalJson: boolean
): { readonly ok: true; readonly json: boolean; readonly mode: "chat" | "screen" } | { readonly ok: false; readonly json: boolean; readonly token: string; readonly args: string } {
  const token = slashToken(line) || "/clear";
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const extras = args.filter((arg) => arg !== "--json");
  if (token === "/cls") {
    return extras.length === 0
      ? { ok: true, json, mode: "screen" }
      : { ok: false, json, token, args: args.join(" ") };
  }
  if (extras.length === 0) {
    return { ok: true, json, mode: "chat" };
  }
  if (extras.length === 1 && /^(chat|context|conversation|history|reset|new)$/i.test(extras[0] ?? "")) {
    return { ok: true, json, mode: "chat" };
  }
  if (extras.length === 1 && /^(screen|terminal|display|tty)$/i.test(extras[0] ?? "")) {
    return { ok: true, json, mode: "screen" };
  }
  return {
    ok: false,
    json,
    token,
    args: args.join(" ")
  };
}

function formatClearChatReceipt(
  json: boolean,
  workflow?: ChatWorkflowCockpitSummary,
  reset?: NewChatResetTarget,
  memoryOutcome?: ClearSessionMemoryOutcome
): string {
  const partial = reset?.kind === "in-memory-only"
    || memoryOutcome?.partial === true
    || (memoryOutcome !== undefined && memoryOutcome.failedCount > 0);
  if (json) {
    return `${JSON.stringify({
      cleared: {
        protocol: CLEAR_PROTOCOL,
        mode: "chat",
        screen: false,
        historyCleared: true,
        memoryPreserved: true,
        transcriptPreserved: reset?.kind === "fresh",
        transcriptReset: true,
        terminalEscapes: false,
        modelTurn: false,
        screenClearCommand: "/cls",
        storedTranscriptDeleted: false,
        deleteStoredTranscriptCommand: TRANSCRIPT_DELETE_COMMAND,
        ...(memoryOutcome !== undefined ? {
          sessionMemoryDeleted: memoryOutcome.deletedCount,
          sessionMemoryVerified: memoryOutcome.verifiedCount,
          sessionMemoryFailed: memoryOutcome.failedCount,
          ...(memoryOutcome.recallExcludedSessionId !== undefined ? { recallExcludedSessionId: memoryOutcome.recallExcludedSessionId } : {}),
          ...(memoryOutcome.recallExcludedAt !== undefined ? { recallExcludedAt: memoryOutcome.recallExcludedAt } : {})
        } : {}),
        ...(partial ? { partial: true } : {}),
        ...chatResetOutcomeJson(reset),
        ...(workflow !== undefined ? { workflow, workflowCleared: true } : {})
      }
    })}\n`;
  }
  const memoryLines: string[] = [];
  if (memoryOutcome !== undefined) {
    if (partial) {
      memoryLines.push(
        `  Session recall update was partial (${memoryOutcome.verifiedCount}/${memoryOutcome.deletedCount} session records removed; user and workspace facts kept).`
      );
    } else {
      memoryLines.push(
        `  Session recall cleared: removed ${memoryOutcome.verifiedCount} session-scope record(s) and excluded session ${memoryOutcome.recallExcludedSessionId ?? "current"} from automatic recall (user and workspace facts kept).`
      );
    }
  } else if (partial) {
    memoryLines.push("  In-memory context cleared (partial: durable session recall store was not updated).");
  }
  return [
    "",
    ...formatChatResetOutcomeLines("Chat context cleared.", reset),
    ...memoryLines,
    "  Use /cls to clear only the screen.",
    `  ${clearScopeNote()}`,
    ...(workflow !== undefined
      ? [
        `  Prior workflow: ${formatWorkflowCockpitSummary(workflow)}`,
        "  Workflow receipt cleared for reset chat context."
      ]
      : []),
    ""
  ].join("\n");
}

function formatClearScreenReceipt(json: boolean, workflow?: ChatWorkflowCockpitSummary): string {
  if (json) {
    return `${JSON.stringify({
      cleared: {
        protocol: CLEAR_PROTOCOL,
        mode: "screen",
        screen: true,
        memoryPreserved: true,
        transcriptPreserved: true,
        historyCleared: false,
        transcriptReset: false,
        terminalEscapes: false,
        modelTurn: false,
        ...(workflow !== undefined ? { workflow } : {})
      }
    })}\n`;
  }
  if (workflow === undefined) {
    return "  - screen cleared; session memory + transcript preserved -\n";
  }
  return [
    "  - screen cleared; session memory + transcript preserved -",
    `  Workflow: ${formatWorkflowCockpitSummary(workflow)}`,
    ""
  ].join("\n");
}

function formatClearArgumentError(line: string, token: string, args: string, json: boolean): string {
  const helpToken = token.slice(1);
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token,
    reason: "unexpected-arguments",
    args,
    valid: token === "/cls"
      ? ["/cls [--json]"]
      : ["/clear [chat|context|screen] [--json]", "/cls [--json]"],
    examples: ["/clear --json", "/clear screen --json", "/cls --json"]
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    `  Command not run: ${token} received unsupported clear arguments.`,
    `  Extra arguments: ${args}`,
    `  Try: ${token === "/cls" ? "/cls --json" : "/clear screen --json or /clear context --json"}`,
    `  Search: /help ${helpToken}`,
    ""
  ].join("\n");
}
