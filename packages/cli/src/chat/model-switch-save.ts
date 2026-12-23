import { setProjectChatModelChoice } from "./config.js";
/**
 * Keeps the model a line-mode `/model` switched to for the project, under the backend name the chat runs on, so the next
 * chat there starts on it, as after a switch in the full screen. A write that fails leaves the switch as it is and says
 * nothing about saving.
 */
export function saveSwitchedModel(
  workspaceRoot: string,
  backend: string | undefined,
  model: string,
): { readonly savedForProject?: true } {
  if (backend === undefined) return {};
  try {
    setProjectChatModelChoice(workspaceRoot, backend.trim(), model);
    return { savedForProject: true };
  } catch {
    return {};
  }
}
