/**
 * Plugins that Omega 1.9.0 or earlier approved. Those versions had no sandbox for a plugin's servers, so the person's yes was
 * for a server with their full access, and an update does not take that back: with unchanged files it runs as it did.
 *
 * Whether an approval is an old one is read from the approval record alone (`plugins.json` in the Omega home): only an older
 * version leaves `sandboxRules` out. Such a version also drops the field from newer records when it writes the file, so newer
 * approvals are listed a second time, in a file it does not know. A list that cannot be read makes no approval an old one.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { withFileLock, type InstalledOmegaPlugin } from "@omega/core";
import { connectHomeDir } from "./connect/store.js";
import { printableName } from "./chat/directory-trust-preview.js";
import { maskForDisplay } from "./environment-variable-name.js";

const PROTOCOL = "omega-plugin-approvals/v1";

/** By plugin id, the fingerprint it holds for. */
interface PluginApprovals {
  /** Approved under the sandbox rules. */
  readonly approved: Readonly<Record<string, string>>;
  /** Approved earlier, and the person was told once that it runs without the sandbox. */
  readonly told: Readonly<Record<string, string>>;
}

const approvalsPath = (env: NodeJS.ProcessEnv): string =>
  path.join(connectHomeDir(env), "plugin-approvals.json");

function fingerprints(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every((entry): entry is [string, string] => typeof entry[1] === "string")
    ? Object.fromEntries(entries)
    : undefined;
}

/** `undefined` for a file that is there and cannot be read. */
function readApprovals(env: NodeJS.ProcessEnv): PluginApprovals | undefined {
  let text: string;
  try {
    text = readFileSync(approvalsPath(env), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { approved: {}, told: {} }
      : undefined;
  }
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    const approved = fingerprints(value?.["approved"]);
    const told = fingerprints(value?.["told"]);
    return value?.["protocol"] === PROTOCOL && approved !== undefined && told !== undefined
      ? { approved, told }
      : undefined;
  } catch {
    return undefined;
  }
}

async function changeApprovals(
  env: NodeJS.ProcessEnv,
  change: (current: PluginApprovals) => PluginApprovals,
): Promise<void> {
  const file = approvalsPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  const locked = async (): Promise<void> => {
    const current = readApprovals(env);
    if (current === undefined) throw new Error(`${file} cannot be read`);
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(
        temporary,
        `${JSON.stringify({ protocol: PROTOCOL, ...change(current) }, null, 2)}\n`,
        { mode: 0o600 },
      );
      renameSync(temporary, file);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  };
  // Nothing here is worth a long wait at the start of a chat.
  await withFileLock(`${file}.lock`, locked, { timeoutMs: 2_000 });
}

const holdsFor = (list: Readonly<Record<string, string>>, plugin: InstalledOmegaPlugin): boolean =>
  Object.hasOwn(list, plugin.id) && list[plugin.id] === plugin.integrity.fingerprint;

const fingerprintsOf = (plugins: readonly InstalledOmegaPlugin[]): Record<string, string> =>
  Object.fromEntries(plugins.map((plugin) => [plugin.id, plugin.integrity.fingerprint]));

/** Whether 1.9.0 or earlier approved this plugin, so its servers run as those versions ran them. */
export function approvedBeforeSandbox(
  plugin: InstalledOmegaPlugin,
  env: NodeJS.ProcessEnv,
): boolean {
  if (plugin.sandboxRules !== undefined) return false;
  const listed = readApprovals(env);
  return listed !== undefined && !holdsFor(listed.approved, plugin);
}

/** List approvals given under the sandbox rules. */
export async function listSandboxApproval(
  plugins: readonly InstalledOmegaPlugin[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await changeApprovals(env, ({ approved, told }) => ({
    approved: { ...approved, ...fingerprintsOf(plugins) },
    told,
  }));
}

/** Drop what is kept about a plugin that was removed. */
export async function forgetSandboxApproval(id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const listed = readApprovals(env);
  if (
    listed === undefined ||
    ![listed.approved, listed.told].some((list) => Object.hasOwn(list, id))
  )
    return;
  const without = (list: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(list).filter(([key]) => key !== id));
  await changeApprovals(env, ({ approved, told }) => ({
    approved: without(approved),
    told: without(told),
  }));
}

/** How a plugin that was approved earlier gets into the sandbox. */
export const sandboxCommand = (plugin: InstalledOmegaPlugin): string =>
  `omega plugins add ${maskForDisplay(shellWord(printableName(plugin.root)))}`;

const shellWord = (text: string): string =>
  /^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

/** The line shown at the first start after an update, and in `plugins list` and `inspect`. */
export const withoutSandboxLine = (plugin: InstalledOmegaPlugin): string =>
  `${plugin.id} runs without the sandbox, as before: an earlier version of Omega approved it. To put it in the sandbox: ${sandboxCommand(plugin)}`;

/** The line for each of these plugins that has not had it yet. A home that cannot be written gets it at every start. */
export async function untoldWithoutSandboxLines(
  plugins: readonly InstalledOmegaPlugin[],
  env: NodeJS.ProcessEnv,
): Promise<readonly string[]> {
  const told = readApprovals(env)?.told ?? {};
  const untold = plugins.filter((plugin) => !holdsFor(told, plugin));
  if (untold.length === 0) return [];
  await changeApprovals(env, (current) => ({
    approved: current.approved,
    told: { ...current.told, ...fingerprintsOf(untold) },
  })).catch(() => undefined);
  return untold.map(withoutSandboxLine);
}
