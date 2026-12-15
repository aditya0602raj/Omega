import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

export interface CdTrustCheckResult {
  readonly trustState: "trusted" | "reduced" | "ask";
  readonly prompt?: string;
}

export interface CdSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  readonly getCwd: () => string;
  /**
   * Moves the session to `nextDir`. Omit it when the agent, its tools and sandbox stay bound to the folder the
   * chat started in: `/cd` then changes nothing and says how to start a chat in the target folder instead.
   */
  readonly setCwd?: (nextDir: string) => void;
  readonly recheckTrust: (nextDir: string) => Promise<CdTrustCheckResult> | CdTrustCheckResult;
  readonly getHistoryCount?: () => number;
}

/**
 * `/cd <dir>` — move the active session's working directory, re-run directory trust for the new
 * folder, and keep the entire conversation history intact.
 */
export function createCdSlashCommand<Ctx>(input: CdSlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/cd",
    summary:
      input.setCwd === undefined
        ? "check another working directory; a chat's folder is fixed, so /cd says how to start omega chat there — /cd <dir>"
        : "change active working directory, re-run directory trust, and preserve history — /cd <dir>",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => slashToken(line) === "/cd",
    run: async (line) => {
      const raw = line.trim().slice("/cd".length).trim();
      const json = input.json || /(?:^|\s)--json(?:\s|$)/.test(raw);
      const targetArg = raw.replace(/(?:^|\s)--json(?=\s|$)/g, " ").trim();
      if (!targetArg) {
        const current = input.getCwd();
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ cd: { ok: true, cwd: current, changed: false } })}\n`
            : `\n  Current directory: ${current}\n  Usage: /cd <dir>\n`,
        );
        return;
      }
      const expanded =
        targetArg === "~"
          ? homedir()
          : targetArg.startsWith("~/")
            ? path.join(homedir(), targetArg.substring(2))
            : targetArg;
      const resolved = path.resolve(input.getCwd(), expanded);
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ cd: { ok: false, error: "not_a_directory", path: resolved } })}\n`
            : `\n  Cannot change directory: "${targetArg}" does not exist or is not a directory.\n`,
        );
        return;
      }
      const previous = input.getCwd();
      if (input.setCwd === undefined) {
        const trust = await input.recheckTrust(resolved);
        const hint = `a chat's folder is fixed: start omega chat --workspace ${resolved}`;
        writeOut(
          input.io,
          json
            ? `${JSON.stringify({ cd: { ok: false, changed: false, error: "session_folder_fixed", cwd: previous, target: resolved, trustState: trust.trustState, hint } })}\n`
            : `\n  Directory not changed: this chat's agent, tools and sandbox stay in ${previous}.\n  To work in ${resolved}, ${hint}.\n`,
        );
        return;
      }
      input.setCwd(resolved);
      const trust = await input.recheckTrust(resolved);
      const historyTurns = input.getHistoryCount?.();
      if (json) {
        writeOut(
          input.io,
          `${JSON.stringify({
            cd: {
              ok: true,
              previous,
              cwd: resolved,
              trustState: trust.trustState,
              ...(trust.prompt !== undefined ? { trustPrompt: trust.prompt } : {}),
              ...(historyTurns !== undefined ? { historyPreservedTurns: historyTurns } : {}),
            },
          })}\n`,
        );
        return;
      }
      const trustLine =
        trust.trustState === "trusted"
          ? "Directory trust: TRUSTED."
          : `Directory trust: ${trust.trustState.toUpperCase()} — ${trust.prompt ?? "confirm trust for this folder before running write/exec tools."}`;
      writeOut(
        input.io,
        `\n  Changed directory: ${resolved}\n  ${trustLine}${historyTurns !== undefined ? `\n  History preserved (${historyTurns} messages).` : ""}\n`,
      );
    },
  };
}
