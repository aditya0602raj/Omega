import { setProjectChatModelChoice } from "./config.js";
import type { ChatCommandIo } from "./types.js";
/**
 * Keeps the model a line-mode `/model` switched to for the project, under the backend name the chat runs on, so the next
 * chat there starts on it, as after a switch in the full screen. Only a switch a person types at a terminal is kept: one
 * that comes from a pipe, a script or a prompt argument counts for that run only. A write that fails leaves the switch as
 * it is and says nothing about saving.
 */
export function saveSwitchedModel(
  io: Pick<ChatCommandIo, "isTty" | "oneShot" | "stdin" | "stdinIsTty">,
  workspaceRoot: string,
  backend: string | undefined,
  model: string,
): { readonly savedForProject?: true } {
  if (backend === undefined || !typedAtTerminal(io)) return {};
  try {
    setProjectChatModelChoice(workspaceRoot, backend.trim(), model);
    return { savedForProject: true };
  } catch {
    return {};
  }
}
/** An injected `stdin` that does not say what it is counts as typed only under a terminal the caller declares. */
function typedAtTerminal(io: Parameters<typeof saveSwitchedModel>[0]): boolean {
  if (io.oneShot === true) return false;
  return (
    io.stdinIsTty ?? (io.stdin !== undefined ? io.isTty === true : process.stdin.isTTY === true)
  );
}
