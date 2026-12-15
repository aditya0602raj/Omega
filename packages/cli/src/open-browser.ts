import { spawn } from "node:child_process";

const DISALLOWED_URL_CHARS = /[\u0000-\u001f\u007f"'`\\<>]/u;

/** Validate an external HTTP(S) URL before handing it to an OS browser launcher. */
function validatedBrowserUrl(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > 4096 || DISALLOWED_URL_CHARS.test(raw)) {
    return undefined;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

/**
 * Open a URL in the operator's default desktop browser (best-effort, non-blocking).
 * Kept in its own zero-dependency leaf module so lightweight CLI commands (`omega login`,
 * `omega subscribe`, `omega auth`) do not pull `@omega/core` through `auth-command.ts`.
 */
export function defaultOpenBrowser(url: string): void {
  const safeUrl = validatedBrowserUrl(url);
  if (safeUrl === undefined) return;
  try {
    const child =
      process.platform === "darwin"
        ? spawn("open", [safeUrl], { stdio: "ignore", detached: true, shell: false })
        : process.platform === "win32"
          ? spawn("rundll32.exe", ["url.dll,FileProtocolHandler", safeUrl], { stdio: "ignore", detached: true, shell: false })
          : spawn("xdg-open", [safeUrl], { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => undefined); // if the opener is missing, the printed paste URL is the fallback
    child.unref();
  } catch {
    // Non-fatal: the flow already printed the paste-this URL.
  }
}
