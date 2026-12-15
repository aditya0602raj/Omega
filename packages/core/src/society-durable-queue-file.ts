/**
 * The default queue file of a society run's durable dispatch, used when `durableDispatch.queueFilePath` is not set.
 *
 * Each run gets its own file, `<cwd>/.omega/societies/<societyId>/run-<ms>-<id>.jsonl`, so two runs of one
 * `societyId` never share items: a re-run without `resume` runs every subtask again, as it does with no queue. The
 * `<id>` is the next number (8 hex digits) after the highest one of that millisecond in the directory, and the file is
 * created exclusively, so the newest run has the last name and the same inputs on the same files give the same path
 * (a run's result carries it). A run with `resume: true` reopens the newest file of its `societyId` instead. The
 * society id is one path segment (`encodeURIComponent`, or a SHA-256 name for `.`, `..` and long ids), so no id
 * reaches outside `.omega/societies`.
 *
 * Cleanup: `runSociety` removes its file when the run is `completed` or its id was not declared (nothing can resume
 * it), and every run first removes run files under `.omega/societies` not written for
 * `SOCIETY_DURABLE_QUEUE_MAX_AGE_MS`. Only names this module writes are removed. A file that cannot be made is not
 * an error for the run: the caller uses an in-memory queue and says why.
 */
import { createHash } from "node:crypto";
import { closeSync, constants as fsConstants, lstatSync, mkdirSync, openSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import path from "node:path";

/** How long a default queue file may go unwritten before a later run removes it: seven days. */
export const SOCIETY_DURABLE_QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const RUN_FILE = /^run-\d{15}-[0-9a-f]{8}\.jsonl(?:\.lock)?$/;
const MAX_SEGMENT_LENGTH = 120;

/** The directory under `.omega/societies` that holds the default queue files of one society id. */
export function societyDurableQueueDirectory(root: string, societyId: string): string {
  const encoded = encodeURIComponent(societyId).replace(/\*/g, "%2A");
  const segment = encoded === "." || encoded === ".." || encoded.length > MAX_SEGMENT_LENGTH
    ? `sha256-${createHash("sha256").update(societyId).digest("hex").slice(0, 32)}`
    : encoded;
  return path.join(root, ".omega", "societies", segment);
}

/**
 * Open the default queue file of a run: the newest file of the society with `resume`, else a new one. The file is
 * created (empty) here, so a directory that cannot be written is found before any subtask is submitted.
 */
export function openSocietyDurableQueueFile(input: {
  readonly societyId: string;
  readonly resume: boolean;
  readonly root?: string;
}): { readonly queueFilePath: string } | { readonly error: string } {
  try {
    const root = input.root ?? process.cwd();
    scheduleThrottledSocietyQueuePrune(root);
    const directory = societyDurableQueueDirectory(root, input.societyId);
    mkdirSync(directory, { recursive: true });
    const latest = input.resume
      ? readdirSync(directory).filter((name) => RUN_FILE.test(name) && name.endsWith(".jsonl")).sort().pop()
      : undefined;
    if (latest === undefined) return { queueFilePath: createRunFile(directory) };
    const queueFilePath = path.join(directory, latest);
    const info = lstatSync(queueFilePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`refusing to open non-regular or symlinked society queue file: ${queueFilePath}`);
    }
    // Resume reopens the file as it is: opened for writing, never created or truncated here, refusing symlinks.
    const openFlags = fsConstants.O_RDWR | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(queueFilePath, openFlags);
    closeSync(fd);
    return { queueFilePath };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Create a new, empty run file: `run-<ms>-<n>.jsonl`, where `<n>` follows the highest number of that millisecond in
 * the directory (a lock left by a removed file counts too). The exclusive create (`wx`) makes a name taken by another
 * run at the same moment move on to the next number instead of sharing its file.
 */
function createRunFile(directory: string): string {
  const prefix = `run-${String(Date.now()).padStart(15, "0")}-`;
  let next = 0;
  for (const name of readdirSync(directory)) {
    if (RUN_FILE.test(name) && name.startsWith(prefix)) {
      next = Math.max(next, Number.parseInt(name.slice(prefix.length, prefix.length + 8), 16) + 1);
    }
  }
  for (; next <= 0xffffffff; next += 1) {
    const file = path.join(directory, `${prefix}${next.toString(16).padStart(8, "0")}.jsonl`);
    try {
      writeFileSync(file, "", { flag: "wx" });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`no free run file name left for this millisecond in ${directory}`);
}

/** Remove a run's default queue file, its lock, and its society directory when that is left empty. */
export function removeSocietyDurableQueueFile(queueFilePath: string): void {
  for (const file of [queueFilePath, `${queueFilePath}.lock`]) {
    try { unlinkSync(file); } catch { /* already gone */ }
  }
  try { rmdirSync(path.dirname(queueFilePath)); } catch { /* not empty, or already gone */ }
}

/** Remove the run files under `<root>/.omega/societies` not written for `SOCIETY_DURABLE_QUEUE_MAX_AGE_MS`. */
export function pruneSocietyDurableQueueFiles(root: string, now: number = Date.now()): void {
  const societies = path.join(root, ".omega", "societies");
  let directories: string[];
  try {
    directories = readdirSync(societies, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return;
  }
  for (const directory of directories) {
    const full = path.join(societies, directory);
    try {
      for (const name of readdirSync(full)) {
        if (!RUN_FILE.test(name)) continue;
        const file = path.join(full, name);
        const info = lstatSync(file);
        if (info.isSymbolicLink()) continue;
        if (now - info.mtimeMs > SOCIETY_DURABLE_QUEUE_MAX_AGE_MS) unlinkSync(file);
      }
      if (readdirSync(full).length === 0) rmdirSync(full);
    } catch {
      // Another run may be writing or removing the same directory; the next run tries again.
    }
  }
}

const SOCIETY_PRUNE_MIN_INTERVAL_MS = 10 * 60 * 1000;
const societyPrunedRootsAt = new Map<string, number>();
const activeSocietyPrunes = new Map<string, { readonly promise: Promise<void>; readonly startNow: () => void }>();

/** Wait (bounded) for an already-scheduled background prune of `root`, if one is still running. */
export async function waitForScheduledSocietyQueuePrune(root: string, maxWaitMs = 250): Promise<void> {
  const key = path.resolve(root);
  const active = activeSocietyPrunes.get(key);
  if (active === undefined) return;
  active.startNow();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      active.promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      })
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Throttled async background prune so starting a society never synchronously scans other societies' directories. */
function scheduleThrottledSocietyQueuePrune(root: string): void {
  const key = path.resolve(root);
  const now = Date.now();
  const last = societyPrunedRootsAt.get(key);
  if (last !== undefined && now - last < SOCIETY_PRUNE_MIN_INTERVAL_MS) return;
  societyPrunedRootsAt.set(key, now);
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let startNow = (): void => {};
  const promise = new Promise<void>((resolve) => {
    const run = (): void => {
      if (started) return;
      started = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      void pruneSocietyDurableQueueFilesAsync(root, SOCIETY_DURABLE_QUEUE_MAX_AGE_MS)
        .catch(() => undefined)
        .finally(() => {
          const current = activeSocietyPrunes.get(key);
          if (current !== undefined && current.promise === promise) activeSocietyPrunes.delete(key);
          resolve();
        });
    };
    startNow = run;
    timer = setTimeout(run, 0);
    if (typeof timer.unref === "function") timer.unref();
  });
  activeSocietyPrunes.set(key, { promise, startNow });
}

async function pruneSocietyDurableQueueFilesAsync(root: string, maxAgeMs: number): Promise<void> {
  const base = path.join(root, ".omega", "societies");
  let dirs: string[];
  try {
    dirs = await readdir(base);
  } catch {
    return;
  }
  const cutoff = Date.now() - maxAgeMs;
  let visited = 0;
  for (const dirName of dirs) {
    visited += 1;
    if (visited % 50 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const dirPath = path.join(base, dirName);
    let dirStat;
    try {
      dirStat = await lstat(dirPath);
    } catch {
      continue;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
    let files: string[];
    try {
      files = await readdir(dirPath);
    } catch {
      continue;
    }
    for (const fileName of files) {
      if (!RUN_FILE.test(fileName)) continue;
      const filePath = path.join(dirPath, fileName);
      try {
        const st = await lstat(filePath);
        if (!st.isSymbolicLink() && st.isFile() && st.mtimeMs < cutoff) {
          await unlink(filePath);
        }
      } catch {
        // Ignore race with concurrent cleanup.
      }
    }
    try {
      const remaining = await readdir(dirPath);
      if (remaining.length === 0) await rmdir(dirPath);
    } catch {
      // Ignore non-empty or concurrently removed dir.
    }
  }
}
