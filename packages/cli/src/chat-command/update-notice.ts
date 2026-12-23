import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { connectHomeDir } from "../connect/store.js";
import type { ChatCommandIo } from "../chat/types.js";
import { hasFlag, writeOut } from "../chat/utils.js";
import { restartedChat } from "../chat/restart-note.js";
import type { UpdateWatch } from "../chat/update-watch.js";
import { cliVersion } from "../cli-version.js";
import { isCiEnvironment } from "../telemetry/config.js";

function userTelemetryEnabledForNotice(env: NodeJS.ProcessEnv): boolean {
  const file = path.join(connectHomeDir(env), "config.json");
  if (!existsSync(file)) return true;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      chat?: { telemetry?: unknown };
      features?: { telemetry?: unknown };
      telemetry?: unknown;
    };
    if (parsed !== null && typeof parsed === "object") {
      if (Object.hasOwn(parsed, "features") && parsed.features !== null && typeof parsed.features === "object" && Object.hasOwn(parsed.features, "telemetry") && typeof parsed.features.telemetry === "boolean") {
        return parsed.features.telemetry;
      }
      if (Object.hasOwn(parsed, "chat") && parsed.chat !== null && typeof parsed.chat === "object" && Object.hasOwn(parsed.chat, "telemetry") && typeof parsed.chat.telemetry === "boolean") {
        return parsed.chat.telemetry;
      }
      if (Object.hasOwn(parsed, "telemetry") && typeof parsed.telemetry === "boolean") {
        return parsed.telemetry;
      }
    }
  } catch { /* keep default */ }
  return true;
}

/** The first line an open chat still has to show: a notice held back for the full-screen chat, or that it restarted. */
let launchLine: string | undefined;
/** The version the launch notice named. */
let announced: string | undefined;

export function takeLaunchLine(): string | undefined {
  const line = launchLine;
  launchLine = undefined;
  return line;
}

/**
 * The launch notice and the daily check. `hold` keeps the notice for the chat to show as a normal line, for a screen
 * that is already drawn. A chat that `/restart` started says so instead (restart-note.ts).
 */
export async function maybeShowChatUpdateNotice(
  args: readonly string[],
  io: ChatCommandIo,
  options: { readonly hold?: boolean } = {},
): Promise<void> {
  if (hasFlag(args, "--json") || io.stdout !== undefined) {
    return;
  }
  const env = io.env ?? process.env;
  const cwd = io.workspace ?? process.cwd();
  try {
    const restarted = restartedChat(env);
    if (restarted !== undefined) {
      const { restartedLine } = await import("../chat/update-watch.js");
      launchLine = restartedLine(restarted);
    }
    if (!userTelemetryEnabledForNotice(env)) {
      return;
    }
    const { maybeShowUpdateNotice, startUpdateCheck, takeLaunchNotice } = await import("../update/update-command.js");
    if (restarted !== undefined || options.hold === true) {
      if ((env["OMEGA_NO_UPDATE_CHECK"] ?? "").length > 0) return;
      const { notice, version } = takeLaunchNotice(env, cliVersion());
      announced = version;
      // A restarted chat is no new launch. The updater the launch started for an install.sh copy still waits for this same
      // process to close, and the update watch of an npm or Homebrew chat asks once a day by itself.
      if (restarted !== undefined) return;
      launchLine = notice;
      startUpdateCheck(cwd, env);
    } else {
      announced = maybeShowUpdateNotice(io, cwd, env);
    }
  } catch {
    /* the update check must never block or break chat startup */
  }
}

/** What this open chat says about updates; undefined where nobody reads it or the user turned it off. */
export async function openChatUpdateWatch(cwd: string, env: NodeJS.ProcessEnv): Promise<UpdateWatch | undefined> {
  if ((env["OMEGA_NO_UPDATE_CHECK"] ?? "").length > 0 || isCiEnvironment(env) || !userTelemetryEnabledForNotice(env)) return undefined;
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) return undefined;
  const { createUpdateWatch } = await import("../chat/update-watch.js");
  return createUpdateWatch({ cwd, env, announced });
}

/** Line mode: print what the full-screen chat shows as a line, before each prompt. A one-shot run has no next prompt. */
export function lineModeUpdates(io: ChatCommandIo, cwd: string): () => Promise<void> {
  if (io.oneShot === true) return async () => undefined;
  const opened = openChatUpdateWatch(cwd, io.env ?? process.env).catch(() => undefined);
  return async () => {
    const line = takeLaunchLine() ?? (await opened)?.poll();
    if (line !== undefined) writeOut(io, `\n  ${line}\n`);
  };
}
