/**
 * The files a tool the team wrote (chat/forged-tools.ts) may not read although Node's permission model lets it read
 * the whole workspace: the protected paths chat's own file tools refuse. `.env` and `secrets` at the workspace root,
 * every `.ssh` folder, and the home credential stores and Omega's own folder where the workspace holds them.
 *
 * `.git` and the project's `.omega` stay readable, as for the commands chat runs, and so does every path
 * `OMEGA_SHELL_KERNEL_READABLE` names. Asking about a closed file (exists, stat, a name pattern) still answers: its content is closed.
 *
 * Node has no "all but these" for `--allow-fs-read`, so a module loaded with `--import` before the tool's code puts a
 * check in front of every function of `fs` and `fs.promises`, which the module loader reads through too, and of
 * `process.loadEnvFile`, and leaves source maps off. With child
 * processes, workers, native addons and `process.binding` refused by the permission model, these are the ways this code
 * reads a file; the exception is a database opened by path with `node:sqlite`. It is a second belt: where the host can,
 * the shell confinement (team-tool-sandbox.ts) hides the home stores from the process itself.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import { classifyProtectedPath } from "@omega/core";
import {
  CHAT_FORBIDDEN_NAMES,
  CHAT_SHELL_KERNEL_READABLE_ENV_VAR,
  chatForbiddenPaths,
  resolveChatKernelReadablePaths,
} from "./sandbox-policy.js";
/** What is closed: `folders` holds every spelling of each closed path; `preload` is the module that closes them. */
export interface TeamToolClosedFiles {
  readonly folders: readonly string[];
  readonly preload: string;
}
/** The path as the kernel sees it, or of a path that does not exist yet, its folder's. */
function realOf(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    try {
      return path.join(realpathSync.native(path.dirname(target)), path.basename(target));
    } catch {
      return target;
    }
  }
}
/** What is closed to a team-written tool in the workspace `root`, less what the operator opened. */
export function teamToolClosedFiles(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): TeamToolClosedFiles {
  const opened = resolveChatKernelReadablePaths(env);
  const readable = (entry: string): boolean =>
    opened.includes(entry) || classifyProtectedPath(entry, root) === "history-state";
  const closed = new Map<string, string>();
  for (const entry of chatForbiddenPaths(root)) {
    if (readable(entry)) continue;
    const at = path.resolve(root, entry);
    for (const spelling of [at, realOf(at)]) if (!closed.has(spelling)) closed.set(spelling, entry);
  }
  const names = CHAT_FORBIDDEN_NAMES.filter((name) => !readable(name));
  const facts = {
    closed: [...closed].map(([at, entry]) => ({ at, entry })),
    names,
    roots: [...new Set([path.resolve(root), realOf(path.resolve(root))])],
    variable: CHAT_SHELL_KERNEL_READABLE_ENV_VAR,
  };
  return {
    folders: [...closed.keys()],
    preload: PRELOAD.replace("__FACTS__", () => JSON.stringify(facts)),
  };
}
// Runs before the tool's code and beside it, so everything it needs is taken here, once: the tool may replace any
// built-in afterwards. That is why it walks strings and arrays by index and calls through `Reflect.apply`.
const PRELOAD = `
import fs from "node:fs"; import path from "node:path"; import url from "node:url"; import module, { syncBuiltinESMExports } from "node:module";
const { closed, names, roots, variable } = __FACTS__;
const { apply, defineProperty, ownKeys } = Reflect, { isView } = ArrayBuffer, { nextTick } = process, { resolve, sep } = path;
const Failure = Error, Later = Promise, copyBytes = Buffer.from, text = Buffer.prototype.toString, real = fs.realpathSync.native, readFile = fs.readFile, loadEnvFile = process.loadEnvFile, fileURLToPath = url.fileURLToPath;
const under = (folder, target) => {
  if (target.length < folder.length) return false;
  for (let i = 0; i < folder.length; i++) if (target[i] !== folder[i]) return false;
  return target.length === folder.length || target[folder.length] === sep;
};
const entryOf = (target) => {
  for (let i = 0; i < closed.length; i++) if (under(closed[i].at, target)) return closed[i].entry;
  for (let r = 0; r < roots.length; r++) {
    if (!under(roots[r], target)) continue;
    let part = "";
    for (let i = roots[r].length; i <= target.length; i++) {
      if (i < target.length && target[i] !== sep) { part += target[i]; continue; }
      for (let n = 0; n < names.length; n++) if (part === names[n]) return names[n];
      part = "";
    }
  }
  return undefined;
};
const refuse = (target) => {
  if (typeof target !== "string" && !isView(target)) return;
  let entry = entryOf(resolve(typeof target === "string" ? target : apply(text, target, ["utf8"])));
  if (entry === undefined) { let found; try { found = real(target); } catch { return; } entry = entryOf(found); }
  if (entry === undefined) return;
  const error = new Failure(entry + " is closed to a tool the team wrote (to open it, start Omega with " + variable + "=" + entry + ")");
  defineProperty(error, "code", { value: "ERR_ACCESS_DENIED", enumerable: true });
  throw error;
};
// One reading of the argument, so what is checked is what is opened: a URL becomes its path, a file handle its number.
const plain = (value) => {
  if (value === null || typeof value !== "object") return value;
  if (isView(value)) return copyBytes(value);
  const number = value.fd;
  return typeof number === "number" ? number : fileURLToPath(value);
};
const guarded = (original, waits) => function (...args) {
  try {
    if (args.length > 0) { args[0] = plain(args[0]); refuse(args[0]); }
  } catch (error) {
    if (waits) return new Later((_, fail) => fail(error));
    const callback = args[args.length - 1];
    if (typeof callback !== "function") throw error;
    nextTick(callback, error);
    return undefined;
  }
  return apply(original, this, args);
};
const passes = /^(?:_.*|[A-Z].*|(?:read|readv|write|writev|close)(?:Sync)?|f(?:chmod|chown|datasync|stat|sync|truncate|utimes)(?:Sync)?|exists(?:Sync)?|(?:access|l?stat|statfs|realpath|glob)(?:Sync)?|watch|watchFile|unwatchFile)$/;
for (const [target, waits] of [[fs, false], [fs.promises, true]]) for (const key of ownKeys(target)) {
  if (typeof key !== "string" || key === "promises" || passes.test(key) || typeof target[key] !== "function") continue;
  target[key] = guarded(target[key], waits);
}
const readByPath = fs.promises.readFile;
fs.promises.readFile = function (file, options) {
  let target;
  try { target = plain(file); } catch (error) { return new Later((_, fail) => fail(error)); }
  if (typeof target !== "number" || typeof file === "number") return readByPath(target, options);
  return new Later((done, fail) => readFile(target, options, (error, data) => (error ? fail(error) : done(data))));
};
process.loadEnvFile = function (file = ".env") { const target = plain(file); refuse(target); return apply(loadEnvFile, process, [target]); };
// With source maps on, Node reads the map a comment names, by path: they stay off.
for (const [holder, key] of [[process, "setSourceMapsEnabled"], [module, "setSourceMapsSupport"]]) if (typeof holder[key] === "function") holder[key] = () => undefined;
syncBuiltinESMExports();
`;
