import type { ReusableLoginVendor } from "../reusable-login.js";
import type { TuiModelOption } from "./types.js";

/** The provider that a sign-in of another tool is saved under when a chat starts with it. */
export const FOUND_LOGIN_PROVIDER: Readonly<Record<ReusableLoginVendor, string>> = {
  codex: "openai",
  "claude-code": "anthropic",
  "github-copilot": "github-copilot",
};

/** The sign-in in words: which account, and the tool it was made in. Never an address. */
export function foundLoginName(login: ReusableLoginVendor): string {
  return login === "codex"
    ? "ChatGPT sign-in from Codex"
    : login === "claude-code"
      ? "Claude sign-in from Claude Code"
      : "GitHub Copilot sign-in from your editor";
}

/**
 * The found sign-ins that the start screen lists below its own two rows. Pure. One that is on screen keeps its
 * place, and one found later goes below it, so the row under the cursor never becomes another one just as Enter is
 * pressed. None is listed before the providers are known, and none that would replace a provider connected in Omega.
 */
export function foundLoginRows(
  shown: readonly ReusableLoginVendor[],
  found: readonly ReusableLoginVendor[],
  options: readonly TuiModelOption[],
): readonly ReusableLoginVendor[] {
  if (options.length === 0) return shown;
  const connected = (login: ReusableLoginVendor): boolean =>
    options.some(
      (option) =>
        option.configured &&
        option.via === "connect" &&
        option.vendor === FOUND_LOGIN_PROVIDER[login],
    );
  return [...shown, ...found.filter((login) => !shown.includes(login) && !connected(login))];
}
