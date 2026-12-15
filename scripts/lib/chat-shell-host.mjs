/**
 * Whether this host gives chat's own shell its Linux mount namespace: the fact the chat approval gate reads
 * (`describeConfinement().shell.mountNamespace.enforced`, OME-1579). Where the namespace cannot be made (unprivileged
 * user namespaces restricted, as on Ubuntu 23.10+ with `kernel.apparmor_restrict_unprivileged_userns=1`, or util-linux
 * tools missing), no shell command runs unasked, so a docs example that shows a low-risk command running on its own
 * cannot print the page's output here.
 *
 * The answer is the product's own probe (`probeLinuxMountConfinement` in packages/core, read from its build), never a
 * hand-rolled `unshare`, so the docs gates skip exactly where the CLI holds commands back.
 *
 *   - Not Linux: `{ unconfined: false }`. There is no mount namespace report there, and the gate holds nothing back.
 *   - Linux, the probe makes the namespace: `{ unconfined: false }`.
 *   - Linux, the probe cannot: `{ unconfined: true, reason }`, with the probe's own reason.
 *   - The probe cannot be loaded (packages/core not built) or throws: `{ unconfined: false, unknown }`. An unknown
 *     answer never skips anything; the example runs and fails or passes on its own.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE_MODULE = path.join("packages", "core", "dist", "sandbox-linux-mount-confinement.js");

/** The marker token and skip reason the docs gates share. */
export const MOUNT_NAMESPACE_REQUIREMENT = "mount-namespace";

const answers = new Map();

/**
 * @param {{ root?: string, platform?: string, loadProbe?: () => Promise<() => { ok: boolean, reason?: string }> }} [options]
 * @returns {Promise<{ unconfined: boolean, reason?: string, unknown?: string }>}
 */
export async function chatShellHost(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return { unconfined: false };
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  const cacheable = options.loadProbe === undefined;
  if (cacheable && answers.has(root)) return answers.get(root);
  let answer;
  try {
    const probe = options.loadProbe !== undefined
      ? await options.loadProbe()
      : (await import(pathToFileURL(path.join(root, PROBE_MODULE)).href)).probeLinuxMountConfinement;
    if (typeof probe !== "function") throw new Error(`${PROBE_MODULE} exports no probeLinuxMountConfinement`);
    const result = probe();
    answer = result.ok ? { unconfined: false } : { unconfined: true, reason: String(result.reason ?? "no reason given") };
  } catch (error) {
    answer = { unconfined: false, unknown: `the mount namespace probe could not be read (${error instanceof Error ? error.message : String(error)}); run pnpm build` };
  }
  if (cacheable) answers.set(root, answer);
  return answer;
}

/**
 * The skip reason for an example whose output needs chat's shell in its mount namespace, or `false` where it can run.
 * Pass it straight to `test(name, { skip }, fn)`.
 *
 * @param {{ unconfined: boolean, reason?: string }} host
 * @returns {string | false}
 */
export function mountNamespaceSkip(host) {
  if (!host.unconfined) return false;
  return `this host gives chat's shell no Linux mount namespace (${host.reason}), so every command asks first and ` +
    "this example cannot print the page's output; it runs where user namespaces are allowed (macOS, or Linux with " +
    "kernel.apparmor_restrict_unprivileged_userns=0)";
}
