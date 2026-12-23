/**
 * The memory keys this user's Omega made in project folders: one SHA-256 per line in the Omega home, never the key itself. A key lies beside the memory
 * file it seals, so a project can bring both; a key named here did not come that way. This is a list of what Omega made, not a proof: it is not signed,
 * and whoever can write in the Omega home can add to it. No `@omega/core` import: the chat fast start loads this.
 */
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { connectBaseHomeDir } from "./connect/store.js";

const OWN_KEYS_FILE = "memory-keys";
const LARGEST_KEY_FILE = 1_024;

/** The key file the store of `filePath` uses: beside the file a link leads to, else beside the name it was given. */
export function memoryKeyFile(filePath: string): string | undefined {
  const file = path.resolve(filePath);
  let real = file;
  try {
    real = realpathSync(file);
  } catch {
    // The memory file is not there yet.
  }
  return [`${real}.key`, `${file}.key`].find(
    (candidate) => lstatSync(candidate, { throwIfNoEntry: false }) !== undefined,
  );
}

function keyLine(keyFile: string): string | undefined {
  try {
    const info = lstatSync(keyFile);
    if (!info.isFile() || info.size > LARGEST_KEY_FILE) return undefined;
    const key = readFileSync(keyFile, "utf8").trim();
    return key === ""
      ? undefined
      : createHash("sha256").update(`omega memory key\0${key}`).digest("hex");
  } catch {
    return undefined;
  }
}

function ownKeysPath(env: NodeJS.ProcessEnv): string {
  return path.join(connectBaseHomeDir(env), OWN_KEYS_FILE);
}

/** Whether this user's Omega made the key in `keyFile`. */
export function isOwnMemoryKey(keyFile: string, env: NodeJS.ProcessEnv): boolean {
  const line = keyLine(keyFile);
  if (line === undefined) return false;
  try {
    return readFileSync(ownKeysPath(env), "utf8").split("\n").includes(line);
  } catch {
    return false;
  }
}

/** Writes down that this user's Omega made the key in `keyFile`. Never throws: a key that is not written down waits for the trust of its folder. */
export function noteOwnMemoryKey(keyFile: string, env: NodeJS.ProcessEnv): void {
  const line = keyLine(keyFile);
  if (line === undefined || isOwnMemoryKey(keyFile, env)) return;
  try {
    const file = ownKeysPath(env);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${line}\n`, { mode: 0o600 }); // one short append: processes that write together do not cut each other's line
  } catch {
    // Not written down, then.
  }
}
