import { chmodSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** The Omega home that per-user state lives under: `OMEGA_HOME`, or `~/.omega`. Profiles are folders inside it. */
export function omegaHomeBase(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
  const custom = Object.prototype.hasOwnProperty.call(env, "OMEGA_HOME") ? env.OMEGA_HOME?.trim() : undefined;
  return custom ? path.resolve(custom) : path.join(homeDir, ".omega");
}

/**
 * Create the Omega home as 0700 when it does not exist yet, so the first writer is not the one that decides its mode.
 *
 * Many writers below the home make their own folders with `recursive: true` and no mode, so under the Ubuntu default umask
 * (0002) the first `omega chat` used to leave `~/.omega` 0775. Local deploy then refused that folder as writable by other
 * users. An existing home is left as it is: changing a folder the user made is not this function's call (local deploy
 * tightens or refuses it, with the `chmod 700` fix). The chmod after mkdir is what makes the mode independent of the umask.
 * Best effort: a home that cannot be made here is left to the writer that needs it to report. Nothing is done on Windows.
 */
export function ensurePrivateOmegaHome(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): void {
  if (process.platform === "win32") return;
  const home = omegaHomeBase(env, homeDir);
  try {
    mkdirSync(path.dirname(home), { recursive: true, mode: 0o700 });
    mkdirSync(home, { mode: 0o700 });
  } catch {
    // EEXIST: an existing home is left alone. Anything else: the writer that needs the home reports it.
    return;
  }
  try { chmodSync(home, 0o700); } catch { /* made by this process; mkdir's own mode then applies */ }
}
