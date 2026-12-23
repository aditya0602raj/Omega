import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { providerKeyFileNames } from "../connect/key-file.js";
import { connectHomeDir, isUnusedClaudeToken } from "../connect/store.js";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import { ownField } from "../own-fields.js";
import { droppedProfileName, oneLine } from "../profile-name.js";
import { profileHome, resolveActiveProfileName } from "./profiles.js";

export interface KeyHomes {
  /** The home whose keys a model call sends: the one of the profile in use, also one saved with `omega profiles use`. */
  readonly sends: string;
  /** The home where /login, /logout and the key commands store and delete keys. */
  readonly stores: string;
  readonly profile: string;
}

/** The one place that says which home keys come from and go to. Every text about an ignored profile name asks here. */
export function keyHomes(env: NodeJS.ProcessEnv): KeyHomes {
  const profile = resolveActiveProfileName(env);
  return { sends: profileHome(env, profile), stores: connectHomeDir(env), profile };
}

export function keyHomesText(env: NodeJS.ProcessEnv): string {
  const { sends, stores, profile } = keyHomes(env);
  return sends === stores
    ? `the home ${oneLine(stores)}`
    : `the keys of the profile "${profile}" in ${oneLine(sends)} for model calls, and the home ${oneLine(stores)} to store and delete keys`;
}

/** The environment that a command line runs in: a chat takes the profile its project names, when the folder is trusted. */
export async function commandEnvironment(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  if (args[0] !== "chat") return env;
  const [{ resolveChatProfileEnvironment }, { chatLaunchWorkspaceRoot }] = await Promise.all([
    import("./config.js"),
    import("./workspace-root.js"),
  ]);
  return resolveChatProfileEnvironment(chatLaunchWorkspaceRoot(args.slice(1)), env).env;
}

/**
 * What the full screen says about an ignored profile name, since the line on stderr is not on that screen: at the start,
 * and where a key is stored or deleted. Undefined when no name was ignored.
 */
export function keyHomeNote(
  what: "start" | "stores" | "stored" | "deletes" | "deleted",
  env: NodeJS.ProcessEnv,
): string | undefined {
  const name = droppedProfileName();
  if (name === undefined) return undefined;
  if (what === "start")
    return `OMEGA_PROFILE "${name}" is not a valid profile name, so this chat goes on as if it were not set, with ${keyHomesText(env)}.`;
  const home = oneLine(keyHomes(env).stores);
  const because = `because the profile name "${name}" is not valid.`;
  if (what === "stores") return `Keys are saved in the home ${home}, ${because}`;
  if (what === "stored") return `The key is saved in the home ${home}, ${because}`;
  if (what === "deletes") return `This deletes from the home ${home}, ${because}`;
  return `Deleted from the home ${home}, ${because}`;
}

/**
 * The home of the key that a request to `vendor` uses in this chat: the profile's own home, as at the start of a chat.
 * Only when that home has nothing for the vendor and the home where /login stores has something, it is that one, so that
 * a key saved with /login answers after /model. Both homes are the same without a profile saved by `omega profiles use`.
 */
export function keyHomeOf(vendor: string, { sends, stores }: KeyHomes): string {
  return sends === stores || holdsKeyFor(vendor, sends) || !holdsKeyFor(vendor, stores)
    ? sends
    : stores;
}

/** Whether `home` has a sign-in, a key or a key file for `vendor`. A file that can not be read counts as having one. */
function holdsKeyFor(vendor: string, home: string): boolean {
  const id = vendor.trim().toLowerCase();
  const saved = savedFields(path.join(home, "connect.json"));
  const added = savedFields(path.join(home, "providers.json"));
  if (saved === undefined || added === undefined) return true;
  const credential = fieldOf(fieldOf(saved, "credentials"), id);
  if (credential !== undefined && !isUnusedClaudeToken(id, fieldOf(credential, "authMode"))) {
    return true;
  }
  const accounts = fieldOf(added, "accounts");
  const ofVendor = (account: unknown): boolean =>
    fieldOf(account, "providerId") === id && fieldOf(account, "status") !== "revoked";
  if (Array.isArray(accounts) && accounts.some(ofVendor)) return true;
  const profile = Object.entries(VENDOR_PROFILES).find(([known]) => known === id)?.[1];
  return providerKeyFileNames(id, profile?.aliases ?? []).some((name) =>
    existsSync(path.join(home, name)),
  );
}

/** The JSON in `file`, `{}` when there is no such file, or undefined when it can not be read. */
function savedFields(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
  }
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? ownField(value, key) : undefined;
}
