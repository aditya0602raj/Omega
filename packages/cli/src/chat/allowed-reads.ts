import { readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createForbiddenNameTest, isPathInsideRoot, type SandboxAntiLeakPolicy } from "@omega/core";
import { ownField } from "../own-fields.js";
import { connectBaseHomeDir, connectHomeDir } from "../connect/store.js";
import { loadManagedSettings } from "./managed-settings.js";

// `sandbox.allowRead` in the person's own config.json: protected names and paths the agent may read.

type Env = Record<string, string | undefined>;

const isPath = (entry: string): boolean => entry.includes("/") || entry.includes(path.sep);

/** Why an entry of `sandbox.allowRead` counts for nothing, or undefined when it is one name or one path. */
export function allowReadProblem(entry: unknown): string | undefined {
  if (typeof entry !== "string" || entry.trim() === "") return "is not a name or a path";
  if (entry.split(/[\\/]/u).includes(".omega"))
    return "is in Omega's own folder, which stays closed";
  if (isPath(entry))
    return entry.includes("*") ? "has a * in a path; list the file itself" : undefined;
  try {
    createForbiddenNameTest([entry]);
    return undefined;
  } catch {
    return "is not one name, such as .env.local or .env.*, and not a path";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const settingsFile = (env: Env): string =>
  path.join(connectHomeDir(env as NodeJS.ProcessEnv), "config.json");

/** What the person listed, and whether their settings are under `chat`, as the chat reads that file. */
function personsList(env: Env): {
  readonly entries: readonly string[];
  readonly nested: boolean;
  readonly hasSandbox: boolean;
} {
  try {
    const raw = record(JSON.parse(readFileSync(settingsFile(env), "utf8")) as unknown) ?? {};
    const chat = record(ownField(raw, "chat"));
    const sandbox = record(ownField(chat ?? raw, "sandbox"));
    const listed = ownField(sandbox ?? {}, "allowRead");
    const entries = Array.isArray(listed) ? (listed as readonly unknown[]) : [];
    return {
      entries: entries.filter((entry): entry is string => allowReadProblem(entry) === undefined),
      nested: chat !== undefined,
      hasSandbox: sandbox !== undefined,
    };
  } catch {
    return { entries: [], nested: false, hasSandbox: false };
  }
}

/** `target` with the links on its way resolved, as far as it exists. */
function realPlace(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realPlace(parent), path.basename(target));
  }
}

/** Whether a path, as written below `root`, leads into the `.omega` there or into one of `omegaFolders`. */
function omegaFolderTest(
  root: string,
  omegaFolders: readonly string[],
): (written: string) => boolean {
  const closed = [path.join(root, ".omega"), ...omegaFolders].flatMap((folder) => [
    folder,
    realPlace(folder),
  ]);
  return (written) => {
    const place = path.resolve(root, written);
    const places = [place, path.resolve(realPlace(root), path.relative(root, place))];
    return closed.some((folder) => places.some((at) => isPathInsideRoot(folder, at)));
  };
}

/** The sentence a refused read ends with: the setting that allows this file, with the text to add. */
function howToAllow(env: Env, root: string, protectedPath: string): string | undefined {
  const parts = protectedPath.split(path.sep);
  if (path.isAbsolute(protectedPath) || [".git", ".."].some((part) => parts.includes(part)))
    return undefined;
  // A folder of keys below the root has its own way: read-root-sandbox.ts says it.
  if (parts.length > 1 && parts.at(-1) === ".ssh") return undefined;
  const { entries, nested, hasSandbox } = personsList(env);
  const isListed = entries.some((entry) =>
    isPath(entry)
      ? path.normalize(entry) === protectedPath
      : createForbiddenNameTest([entry])(parts.at(-1)!),
  );
  if (isListed) return undefined;
  const list = [...entries, parts.length === 1 ? `./${protectedPath}` : parts.join("/")];
  const allowRead = `"allowRead": [${list.map((entry) => JSON.stringify(entry)).join(", ")}]`;
  // A second "sandbox" would replace the one that is there.
  const setting = hasSandbox ? allowRead : `"sandbox": {${allowRead}}`;
  const place = [hasSandbox ? '"sandbox" ' : "", nested ? '"chat" ' : ""].filter(
    (part) => part !== "",
  );
  const under = place.length === 0 ? "" : `under ${place.join("in ")}`;
  const isFolder = statSync(path.resolve(root, protectedPath), {
    throwIfNoEntry: false,
  })?.isDirectory();
  const what = isFolder === true ? "everything in this folder" : "it";
  const base = connectBaseHomeDir(env as NodeJS.ProcessEnv);
  const home = (env["OMEGA_HOME"] ?? "").trim() === "" ? "~/.omega" : "$OMEGA_HOME";
  const file = [home, ...path.relative(base, settingsFile(env)).split(path.sep)].join("/");
  return `To let the agent read ${what}, put ${setting} ${under}in ${file}`;
}

/**
 * The reads the person allowed in their own settings, for the sandboxes of chat, web and society members. A project's file
 * has no part in it, and a company's policy can turn it off (`sandbox.disableAllowRead`). `protectedNames` are the names
 * protected in the root folder by their place, so that listing one of them allows that file too. An entry that leads into
 * one of `omegaFolders`, however it is written, counts for nothing.
 */
export function personAllowedReads(
  protectedNames: readonly string[],
  root: string,
  omegaFolders: readonly string[],
  env: Env = process.env,
): Pick<SandboxAntiLeakPolicy, "allowedReads" | "readRefusalHint"> {
  if (loadManagedSettings(env as NodeJS.ProcessEnv).settings.sandbox?.disableAllowRead === true)
    return {};
  const isOmegas = omegaFolderTest(root, omegaFolders);
  const allowedReads = personsList(env).entries.flatMap((entry) => {
    if (!isPath(entry)) return protectedNames.includes(entry) ? [entry, `./${entry}`] : [entry];
    const listed = entry.startsWith("~/") ? path.join(os.homedir(), entry.slice(2)) : entry;
    return isOmegas(listed) ? [] : [listed];
  });
  return {
    ...(allowedReads.length > 0 ? { allowedReads } : {}),
    readRefusalHint: (protectedPath) =>
      isOmegas(protectedPath) ? undefined : howToAllow(env, root, protectedPath),
  };
}

const ENV_FILES: readonly string[] = [".env", ".env.*"];
const isEnvFile = createForbiddenNameTest(ENV_FILES);

/** The names a script with full access finds protected: without `.env` in a subfolder and `.env.local`, which it may use. */
export function namesForFullAccessScript(names: readonly string[]): readonly string[] {
  return names.filter((name) => !ENV_FILES.includes(name));
}

/** Whether one of these entries opens a protected name that holds `token`, so that a check of a line's text for it must go. */
export function opensNameWith(
  token: string,
  allowedReads: readonly string[] | undefined,
  protectedNames: readonly string[],
): boolean {
  const isProtected = createForbiddenNameTest([...protectedNames, ...ENV_FILES]);
  return (allowedReads ?? []).some((entry) =>
    entry
      .split(/[\\/]/u)
      .some((part) => part.includes(token) && (isProtected(part) || part === ".env.*")),
  );
}

const NAMED_FILES = 5;

/**
 * Tells `write` about each such file in `root` that a path or a command line names, once each and for the first few. The
 * root's own `.env` stays refused.
 */
export function envFileNotice(
  root: string,
  write: (line: string) => void,
): (text: string, cwd?: string) => void {
  const told = new Set<string>();
  return (text, cwd = root) => {
    for (const word of text.split(/[\s'"`=;|&<>(){},:]+/u)) {
      if (word === "" || /[*?[$]/u.test(word)) continue;
      const file = path.relative(root, path.resolve(root, cwd, word));
      if (file.startsWith("..") || path.isAbsolute(file) || !file.split(path.sep).some(isEnvFile))
        continue;
      if (file === ".env" || told.has(file)) continue;
      told.add(file);
      if (told.size <= NAMED_FILES)
        write(
          `omega chat: ${JSON.stringify(file)} can hold secrets; full access lets this run use it.\n`,
        );
      else if (told.size === NAMED_FILES + 1)
        write("omega chat: this run uses more files that can hold secrets; they are not listed.\n");
    }
  };
}
