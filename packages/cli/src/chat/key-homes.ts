import { connectHomeDir } from "../connect/store.js";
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
