import { createHash } from "node:crypto";
import { mkdir, readFile, readlink, rm, rmdir } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { ownField } from "../internal/own-fields.js";

/**
 * Who holds a dream lock. A process id says something only on the machine that gave it, until that machine starts again, so a lock names both. A lock
 * whose process is gone is taken over at once; every other lock is waited for until it is old.
 */

/** Seconds two readings of one machine's start time may differ by. */
const BOOT_TOLERANCE_SECONDS = 2;

export interface DreamLockHost {
  /** On Linux also this start of the machine and this process namespace. */
  readonly host: string;
  /** Start of the machine in seconds, where `host` does not hold it. */
  readonly bootedAt?: number;
}

/** Where this process runs, or `undefined` when that cannot be told: its locks are then only ever waited for. */
export async function dreamLockHost(): Promise<DreamLockHost | undefined> {
  const digest = (text: string): string =>
    createHash("sha256").update(text).digest("hex").slice(0, 16);
  if (process.platform !== "linux")
    return {
      host: digest(`${process.platform}:${hostname()}`),
      bootedAt: Math.round(Date.now() / 1000 - uptime()),
    };
  try {
    const space = await readlink("/proc/self/ns/pid");
    const boot = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
    return { host: digest(`${hostname()}:${space}:${boot.trim()}`) };
  } catch {
    return undefined;
  }
}

/** Whether the process that wrote `lock` is certainly gone. An id that is in use, also by a later process, is not: that lock is waited for. */
async function holderIsGone(lock: string): Promise<boolean> {
  let held: unknown;
  try {
    held = JSON.parse(lock);
  } catch {
    return false;
  }
  if (held === null || typeof held !== "object") return false;
  const here = await dreamLockHost();
  if (here === undefined || ownField(held, "host") !== here.host) return false;
  if (here.bootedAt !== undefined) {
    const bootedAt: unknown = ownField(held, "bootedAt");
    if (
      typeof bootedAt !== "number" ||
      !(Math.abs(bootedAt - here.bootedAt) <= BOOT_TOLERANCE_SECONDS)
    )
      return false;
  }
  const pid: unknown = ownField(held, "pid");
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid)
    return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Remove the lock file that holds `lock` when its process is gone. One caller does it: the others find the claim or another text in the file, so none of
 * them removes the lock that was made since. A claim whose own process stops is left, and the lock is then waited for as before.
 */
export async function removeLockOfGoneProcess(lockFile: string, lock: string): Promise<boolean> {
  if (!(await holderIsGone(lock))) return false;
  const claim = `${lockFile}.${createHash("sha256").update(lock).digest("hex").slice(0, 16)}`;
  try {
    await mkdir(claim, { mode: 0o700 });
  } catch {
    return false;
  }
  try {
    if ((await readFile(lockFile, "utf8")) !== lock) return false;
    await rm(lockFile);
    return true;
  } catch {
    return false;
  } finally {
    await rmdir(claim).catch(() => undefined);
  }
}
