/**
 * The folder where Node keeps the compiled form of Omega's own program, so the next chat start does not compile it again:
 * `<Omega home>/compile-cache/<Omega version>`, with one folder per Node version inside, named by Node.
 *
 * What is in it runs as code in Omega. So it is used only when every part belongs to this user, nobody else can write it
 * and no part is a link. On any doubt the start goes on without it, and only `omega doctor` says why.
 *
 * A start does not make `compile-cache` itself. A chat makes it when it ends, if none of its commands could write Omega's
 * home (chat/compile-cache-guard.ts); a chat whose commands could deletes it. So does every other command of Omega that may
 * start one. On a host that cannot keep a command from writing the home, nothing makes or uses it.
 *
 * The launcher contains this file (scripts/bundle.mjs), so it may import only what Node ships.
 */
import { subscribe } from "node:diagnostics_channel";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  type Stats,
} from "node:fs";
import { enableCompileCache } from "node:module";
import path from "node:path";

/** A chat fills about 13 MB. A folder above this is emptied at the next start. */
export const COMPILE_CACHE_MAX_BYTES = 64 * 1024 * 1024;

/** Why a home folder that is reached through a link is not used. */
export const HOME_BEHIND_LINK = "a part of its path is a link";

type Env = Readonly<Record<string, string | undefined>>;
export type CompileCacheFolder =
  | { readonly state: "ready"; readonly folder: string; readonly bytes: number }
  | { readonly state: "none" }
  | { readonly state: "refused"; readonly path: string; readonly reason: string };

class Refused extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Refuses what is a link, belongs to someone else, or has one of the `closed` permission bits. */
function checkOwn(target: string, uid: number, closed: number, kind: "folder" | "file"): Stats {
  const info = lstatSync(target);
  if (info.isSymbolicLink()) throw new Refused(target, "it is a link");
  if (kind === "folder" ? !info.isDirectory() : !info.isFile())
    throw new Refused(target, `it is not a ${kind}`);
  if (info.uid !== uid) throw new Refused(target, "it belongs to another user");
  if ((info.mode & closed) !== 0) throw new Refused(target, "other users can open or change it");
  return info;
}

/** The size of what Node wrote for this version, with every folder and file checked. */
function checkContents(folder: string, uid: number): number {
  let bytes = 0;
  for (const perNode of readdirSync(folder)) {
    const inside = path.join(folder, perNode);
    checkOwn(inside, uid, 0o077, "folder");
    for (const name of readdirSync(inside)) {
      try {
        bytes += checkOwn(path.join(inside, name), uid, 0o077, "file").size;
      } catch (error) {
        if (!isMissing(error)) throw error; // another Omega that ends now renames its files
      }
    }
  }
  return bytes;
}

function makeFolder(folder: string): boolean {
  try {
    mkdirSync(folder, { mode: 0o700 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** Only what the command was started with counts: os.homedir() would also read a HOME that a project's file set since. */
export function omegaHomeOf(env: Env): string | undefined {
  const own = env["OMEGA_HOME"]?.trim();
  if (own) return own;
  const user = env["HOME"]?.trim();
  return user ? path.join(user, ".omega") : undefined;
}

/** Omega's home and this user, or undefined where there is no home to keep a cache in. Throws Refused. */
function checkedHome(env: Env): { readonly omegaHome: string; readonly uid: number } | undefined {
  // Windows has no owner and mode to check here.
  if (process.platform === "win32" || typeof process.getuid !== "function") return undefined;
  const uid = process.getuid();
  const home = omegaHomeOf(env);
  if (home === undefined) return undefined;
  // A relative path would be read from the project folder.
  if (!path.isAbsolute(home)) throw new Refused(home, "it is not a full path");
  const omegaHome = path.resolve(home);
  // Omega's home is not made here: before the first use there is nothing to keep a cache in.
  if (realpathSync(omegaHome) !== omegaHome) throw new Refused(omegaHome, HOME_BEHIND_LINK);
  checkOwn(omegaHome, uid, 0o022, "folder");
  return { omegaHome, uid };
}

function find(env: Env, version: string, make: boolean): CompileCacheFolder {
  const checked = checkedHome(env);
  if (checked === undefined) return { state: "none" };
  const { omegaHome, uid } = checked;
  const all = path.join(omegaHome, "compile-cache");
  const folder = path.join(all, version);
  checkOwn(all, uid, 0o077, "folder");
  if (make && makeFolder(folder)) {
    for (const other of readdirSync(all)) {
      if (other !== version) rmSync(path.join(all, other), { recursive: true, force: true });
    }
  }
  checkOwn(folder, uid, 0o077, "folder");
  let bytes = checkContents(folder, uid);
  if (make && bytes > COMPILE_CACHE_MAX_BYTES) {
    for (const perNode of readdirSync(folder))
      rmSync(path.join(folder, perNode), { recursive: true, force: true });
    bytes = 0;
  }
  return { state: "ready", folder, bytes };
}

/**
 * Looks at the folder. With `make`, and only inside a `compile-cache` that is there, it also makes this version's, removes
 * other versions' and empties one that is too big.
 */
export function compileCacheFolder(env: Env, version: string, make = false): CompileCacheFolder {
  try {
    return find(env, version, make);
  } catch (error) {
    if (error instanceof Refused)
      return { state: "refused", path: error.path, reason: error.reason };
    if (isMissing(error)) return { state: "none" };
    const { path: at, code } = error as NodeJS.ErrnoException;
    return {
      state: "refused",
      path: at ?? "",
      reason: `it cannot be read or made (${code ?? "unknown error"})`,
    };
  }
}

/** Makes the empty `compile-cache`, which the next start fills. Never throws. */
export function makeCompileCache(env: Env): void {
  try {
    const checked = checkedHome(env);
    if (checked !== undefined) makeFolder(path.join(checked.omegaHome, "compile-cache"));
  } catch {
    // The next start goes on without it.
  }
}

/** Deletes the cache of every version. Removes a link itself, not what it points at. Never throws. */
export function deleteCompileCache(env: Env): void {
  const home = omegaHomeOf(env);
  if (home === undefined || !path.isAbsolute(home)) return;
  try {
    rmSync(path.join(home, "compile-cache"), { recursive: true, force: true });
  } catch {
    // A start checks the folder again before it uses it.
  }
}

/** Where core looks for the program that puts a command under Linux's file rules (sandbox-linux-landlock.ts). */
const PYTHONS = ["/usr/bin/python3", "/bin/python3", "/usr/local/bin/python3"];

/**
 * Whether this host can keep a command from writing Omega's home. Where it cannot, no check of the cache helps: a command
 * runs as this user and can make files that pass each one. So this asks only for what a command cannot change, and starts
 * nothing, because it runs before the first screen: macOS has its sandbox, and Linux has Landlock in its kernel, no filter
 * on this process that could refuse it, and a complete Python to turn it on. Unclear means no.
 */
export function hostConfinesWrites(platform: string = process.platform, root = "/"): boolean {
  const at = (file: string): string => path.join(root, file);
  const executable = (file: string): boolean => {
    try {
      accessSync(at(file), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  try {
    if (platform === "darwin") return executable("/usr/bin/sandbox-exec");
    if (platform !== "linux") return false;
    const kernel = readFileSync(at("/sys/kernel/security/lsm"), "utf8").trim().split(",");
    if (!kernel.includes("landlock")) return false;
    if (!/^Seccomp:\s*0$/mu.test(readFileSync(at("/proc/self/status"), "utf8"))) return false;
    const found = PYTHONS.find(executable);
    if (found === undefined) return false;
    const python = realpathSync(at(found)); // .../bin/python3.12, with its library in .../lib/python3.12
    return ["lib", "lib64"].some((library) => {
      try {
        const name = path.basename(python);
        const ctypes = path.join(python, "..", "..", library, name, "ctypes", "__init__.py");
        return /^python3\.\d+$/u.test(name) && lstatSync(ctypes).isFile();
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** The folder a chat with these arguments works in; every one that is named, should there be more. */
function chatWorkspaces(args: readonly string[], cwd: string): string[] {
  const named = args.flatMap((arg, index) => {
    if (arg === "--workspace") return [args[index + 1] ?? ""];
    return arg.startsWith("--workspace=") ? [arg.slice("--workspace=".length)] : [];
  });
  // The chat takes a flag in place of the folder as no folder.
  return (named.length === 0 ? [""] : named).map((folder) =>
    realpathSync(path.resolve(cwd, folder.startsWith("-") ? "" : folder)),
  );
}

/** Both are real paths. */
const holds = (folder: string, inside: string): boolean => {
  const relative = path.relative(folder, inside);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/** The user's own switch and folder for Node's cache. */
const userDecides = (env: Env): boolean =>
  env["NODE_DISABLE_COMPILE_CACHE"] !== undefined || env["NODE_COMPILE_CACHE"] !== undefined;

/** What the launcher leaves for the chat, tied to the home Omega was started with: a project's file cannot move it. */
export interface StartCache {
  readonly home: string;
  readonly make: () => void;
  readonly remove: () => void;
}
const START_CACHE = Symbol.for("omega.start-cache");
type WithStartCache = { [START_CACHE]?: StartCache };

/** Undefined when Omega was not started by its launcher. */
export const startCache = (): StartCache | undefined => (globalThis as WithStartCache)[START_CACHE];

/**
 * Turns the cache on for this process only: what it starts does not inherit it. Stays off in a chat whose workspace
 * holds the cache, where a command may be able to write it. Never throws and never prints.
 */
export function useCompileCache(
  env: Env,
  version: string,
  args: readonly string[] = [],
  cwd = process.cwd(),
): void {
  const home = omegaHomeOf(env);
  if (home === undefined) return;
  let removed = false;
  (globalThis as WithStartCache)[START_CACHE] = {
    home,
    make: () => {
      if (!removed && !userDecides(env) && hostConfinesWrites()) makeCompileCache(env);
    },
    remove: () => {
      removed = true; // a chat that deletes it would only make the next one fill it for nothing
      deleteCompileCache(env);
    },
  };
  if (userDecides(env)) return; // Node has read them already
  try {
    if (!hostConfinesWrites()) return;
    if (chatWorkspaces(args, cwd).some((workspace) => holds(workspace, home))) return;
    const found = compileCacheFolder(env, version, true);
    if (found.state !== "ready") return;
    const umask = process.umask(0o077); // Node makes its folder now
    try {
      enableCompileCache(found.folder);
    } finally {
      process.umask(umask);
    }
  } catch {
    // The chat starts without it.
  }
}

/** Commands that start nothing a model or a project wrote. A shell runs `completion` at each of its starts. */
const KEEPS_CACHE = new Set(
  "--version -v version --help -h help status config doctor update upgrade login logout whoami auth account sessions theme telemetry completion completions".split(
    " ",
  ),
);

/**
 * For every command of Omega but the chat: deletes the cache after each program that this process started, and when it ends,
 * because the program may have been a model's or a project's and have written there. It asks about none of them: they start
 * in many places and packages, and several run without a sandbox. A command that is not known here deletes it too.
 */
export function clearCompileCacheAfterCommands(env: Env, command: string): void {
  if (KEEPS_CACHE.has(command)) return;
  const remove = (): void => deleteCompileCache(env);
  // Node reports each program it starts here, except those it waits for (spawnSync): these count when Omega ends.
  subscribe("child_process", (message) => {
    (message as { readonly process: NodeJS.EventEmitter }).process.once("exit", remove);
  });
  process.once("exit", remove);
}
