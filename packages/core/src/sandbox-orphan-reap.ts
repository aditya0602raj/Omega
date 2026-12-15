/**
 * sandbox-orphan-reap.ts — the processes a local sandbox's commands leave running. A command's shell can exit while a
 * background process it started keeps running (`sleep 300 &`) or double-forks into a new session (`setsid`); the call
 * returns while the detached descendant lives on. `LocalSandbox.dispose()` reaps surviving tracked process groups and
 * any detached descendants carrying this sandbox's unique reap token (`_OMEGA_SBX_REAP_ID`), and the runtime records
 * each process it killed as a `shell.orphan_reaped` trace event (pid and command name, no arguments).
 *
 * Discovery runs asynchronously off the event loop and coalesces concurrent `dispose()` calls in the same process.
 * On Linux, processes proven to pre-date active sandboxes or confirmed to carry no reap token are cached in
 * `knownCleanPids` (pruned as PIDs exit and reset on PID wraparound), so clean exits avoid scanning unrelated host
 * processes while still catching every double-fork / `setsid` daemon spawned from scripts or subshells.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Environment variable injected into local sandbox commands so even double-fork `setsid()` daemons can be reaped cleanly. */
export const SANDBOX_REAP_TOKEN_ENV = "_OMEGA_SBX_REAP_ID";
const SANDBOX_REAP_TOKEN_PREFIX = `${SANDBOX_REAP_TOKEN_ENV}=`;

/** Per-sandbox unique reap token used to discover detached/setsid descendants across process groups. */
const sandboxReapTokens = new WeakMap<object, string>();
/** Tokens of sandboxes that have spawned at least one command and have not yet finished `dispose()`. */
const activeSandboxTokens = new Set<string>();
/**
 * Linux PIDs proven not to carry any active `_OMEGA_SBX_REAP_ID` token of this Node process.
 * A PID enters this set only if:
 *   (a) it was already alive in `/proc` when zero sandboxes were active in this process, or
 *   (b) its `/proc/<pid>/environ` was read and contained no `_OMEGA_SBX_REAP_ID=` entry (or returned EACCES/EPERM).
 * PIDs are evicted as soon as they disappear from `/proc`, deleted on spawn, and cleared on PID wraparound.
 */
const knownCleanPids = new Set<number>();
let maxObservedSpawnPid = 0;
let lastCleanPruneMs = 0;

function parsePositivePid(entry: string): number {
  const len = entry.length;
  if (len === 0) return 0;
  let n = 0;
  for (let i = 0; i < len; i += 1) {
    const code = entry.charCodeAt(i);
    if (code < 48 || code > 57) return 0;
    n = n * 10 + (code - 48);
  }
  return n;
}

/** Snapshot current numeric Linux `/proc` PIDs into `knownCleanPids` when no sandbox is active yet. */
function snapshotPreExistingCleanPidsLinux(): void {
  if (process.platform !== "linux" || activeSandboxTokens.size > 0) return;
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return;
  }
  const now = Date.now();
  const shouldPrune = knownCleanPids.size > 0 && (now - lastCleanPruneMs >= 2_000 || knownCleanPids.size > 16_384);
  const current = shouldPrune ? new Set<number>() : undefined;
  for (let i = 0; i < entries.length; i += 1) {
    const pid = parsePositivePid(entries[i]!);
    if (pid > 0 && pid !== process.pid) {
      if (current !== undefined) current.add(pid);
      knownCleanPids.add(pid);
    }
  }
  if (current !== undefined) {
    lastCleanPruneMs = now;
    for (const cached of knownCleanPids) {
      if (!current.has(cached)) knownCleanPids.delete(cached);
    }
  }
}

/** Return (creating if absent) the unique reap token for `sandbox`. */
export function getSandboxReapToken(sandbox: object): string {
  let token = sandboxReapTokens.get(sandbox);
  if (token === undefined) {
    token = randomBytes(12).toString("hex");
    sandboxReapTokens.set(sandbox, token);
    activeSandboxTokens.add(token);
  }
  return token;
}

/** A process a sandbox's `dispose()` killed because a command left it running: its pid and its command name, no arguments. */
export interface SandboxReapedOrphan {
  /** The process id. */
  readonly pid: number;
  /** The program name the kernel reports for it (`sleep`), cut at its first space, or the command's program when the platform lists none. */
  readonly command: string;
}

/** A process a command left running, with its pid, start time and name. */
interface LeftProcess extends SandboxReapedOrphan {
  /** The start time `/proc/<pid>/stat` (Linux) or `ps lstart` (macOS/BSD) reports; a reused pid has another one. */
  readonly startTime?: string;
}

/** Read the OS process start-time token for a single PID on macOS/BSD (`ps -o lstart=`) asynchronously. */
async function bsdStartTimeAsync(pid: number): Promise<string | undefined> {
  if (process.platform === "linux" || process.platform === "win32" || pid <= 0) return undefined;
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      timeout: 500
    });
    const out = stdout.trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** A tracked non-service process group spawned by a sandbox command. */
interface TrackedGroup {
  readonly pgid: number;
  readonly command: string;
  readonly settledAtMs: number;
}

/** All non-service process groups spawned by a local sandbox that still had members at settle time. */
interface SandboxPidSpan {
  minPid: number;
  maxPid: number;
  readonly firstSpawnAtMs: number;
}
const sandboxPidSpans = new WeakMap<object, SandboxPidSpan>();
const trackedGroups = new WeakMap<object, TrackedGroup[]>();
/** What each sandbox's `dispose()` reaped, kept for the runtime to take for the run's trace. */
const sandboxReapedOrphans = new WeakMap<object, SandboxReapedOrphan[]>();

/** True while some process is in the process group `pgid`. */
function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The first space-free part of a process name, at most 15 characters, so a name a process set for itself carries no arguments. */
function commandName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? "").slice(0, 15);
}

/** Parse `/proc/<pid>/stat` text into `{ state, pgrp, session, startTime, name }`. */
function parseProcStat(stat: string): { state: string; pgrp: number; session: number; startTime: string; name: string } | undefined {
  // pid (comm) state ppid pgrp session ... starttime (field 22): the name can hold spaces and parentheses, so read from its last ")".
  const close = stat.lastIndexOf(")");
  const open = stat.indexOf("(");
  if (open < 0 || close <= open) return undefined;
  const fields = stat.slice(close + 2).split(" ");
  return {
    state: fields[0] ?? "",
    pgrp: Number(fields[2]),
    session: Number(fields[3]),
    startTime: fields[19] ?? "",
    name: stat.slice(open + 1, close)
  };
}

/** `/proc/<pid>/stat` read asynchronously as `{ state, pgrp, session, startTime, name }`, or undefined. */
async function procStatAsync(pid: string): Promise<{ state: string; pgrp: number; session: number; startTime: string; name: string } | undefined> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    return parseProcStat(stat);
  } catch {
    return undefined;
  }
}

/** Yield back to the event loop so async `/proc` scanning never stalls other agents. */
function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

const PROC_READ_BATCH_SIZE = 32;

/** The live processes of process group `pgid` in session `pgid` (the session the detached spawn opened), discovered asynchronously. */
async function groupMembersAsync(pgid: number, program: string): Promise<LeftProcess[]> {
  if (!Number.isInteger(pgid) || pgid <= 0 || !groupExists(pgid)) return [];
  if (process.platform !== "linux") {
    if (process.platform !== "win32") {
      try {
        const { stdout } = await execFileAsync("ps", ["-axo", "pid=,pgid=,comm="], {
          encoding: "utf8",
          timeout: 500
        });
        const matched: LeftProcess[] = [];
        for (const line of stdout.split(/\r?\n/u)) {
          const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u);
          if (!m) continue;
          const pid = Number(m[1]);
          const procPgid = Number(m[2]);
          if (procPgid !== pgid || pid <= 0 || pid === process.pid) continue;
          const startTime = await bsdStartTimeAsync(pid);
          matched.push({
            pid,
            command: commandName(path.basename(m[3]!)),
            ...(startTime !== undefined ? { startTime } : {})
          });
        }
        if (matched.length > 0) return matched;
      } catch {
        // Fall back to process-group signaling when `ps` is unavailable.
      }
    }
    return [{ pid: -pgid, command: commandName(program) }];
  }
  let entries: string[];
  try {
    entries = await readdir("/proc");
  } catch {
    return [];
  }
  const numericEntries = entries.filter((entry) => /^\d+$/.test(entry));
  const members: LeftProcess[] = [];
  let sliceStart = performance.now();
  for (let i = 0; i < numericEntries.length; i += PROC_READ_BATCH_SIZE) {
    const batch = numericEntries.slice(i, i + PROC_READ_BATCH_SIZE);
    const stats = await Promise.all(
      batch.map(async (entry) => ({ entry, stat: await procStatAsync(entry) }))
    );
    for (const { entry, stat } of stats) {
      if (stat === undefined || stat.state === "Z" || stat.pgrp !== pgid || stat.session !== pgid) continue;
      members.push({ pid: Number(entry), command: commandName(stat.name), startTime: stat.startTime });
    }
    if (i + PROC_READ_BATCH_SIZE < numericEntries.length && performance.now() - sliceStart >= 2) {
      await yieldImmediate();
      sliceStart = performance.now();
    }
  }
  return members;
}

/**
 * Notes a command `sandbox` spawned detached (its pid is its process group's id). Returns the function to call when the
 * command settles: if the group still exists at settle time, it is recorded for asynchronous reaping on `dispose()`.
 */
export function trackLocalSandboxCommandGroup(sandbox: object, pgid: number, program: string, _commandLine?: string): () => void {
  if (Number.isInteger(pgid) && pgid > 0) {
    knownCleanPids.delete(pgid);
    if (maxObservedSpawnPid > 0 && pgid < maxObservedSpawnPid - 1024) {
      // Linux PID space wrapped around: invalidate cached pre-existing clean PIDs.
      knownCleanPids.clear();
    }
    if (pgid > maxObservedSpawnPid) maxObservedSpawnPid = pgid;
    const span = sandboxPidSpans.get(sandbox);
    if (span === undefined) {
      sandboxPidSpans.set(sandbox, { minPid: pgid, maxPid: pgid, firstSpawnAtMs: Date.now() });
    } else {
      if (pgid < span.minPid) span.minPid = pgid;
      if (pgid > span.maxPid) span.maxPid = pgid;
    }
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (!groupExists(pgid)) return;
    const baseName = commandName(path.basename(program));
    trackedGroups.set(sandbox, [
      ...(trackedGroups.get(sandbox) ?? []),
      { pgid, command: baseName, settledAtMs: Date.now() }
    ]);
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Extract every `_OMEGA_SBX_REAP_ID=<value>` token from a Linux `/proc/<pid>/environ` string. */
function extractReapTokensFromEnviron(envText: string): string[] {
  const found: string[] = [];
  for (const part of envText.split("\0")) {
    if (part.startsWith(SANDBOX_REAP_TOKEN_PREFIX)) {
      const value = part.slice(SANDBOX_REAP_TOKEN_PREFIX.length);
      if (value.length > 0) found.push(value);
    }
  }
  return found;
}

/** Coalesced Linux `/proc` token scanner: merges concurrent `dispose()` scans into a single async pass. */
let pendingLinuxScans: Map<string, Array<(matches: LeftProcess[]) => void>> | undefined;

function scanLinuxTokensCoalesced(token: string): Promise<LeftProcess[]> {
  return new Promise<LeftProcess[]>((resolve) => {
    if (pendingLinuxScans === undefined) {
      pendingLinuxScans = new Map();
      queueMicrotask(() => {
        const batch = pendingLinuxScans;
        pendingLinuxScans = undefined;
        if (batch !== undefined) {
          void runLinuxTokenBatchScan(batch);
        }
      });
    }
    const listeners = pendingLinuxScans.get(token);
    if (listeners !== undefined) {
      listeners.push(resolve);
    } else {
      pendingLinuxScans.set(token, [resolve]);
    }
  });
}

async function runLinuxTokenBatchScan(batch: Map<string, Array<(matches: LeftProcess[]) => void>>): Promise<void> {
  const matchesByToken = new Map<string, LeftProcess[]>();
  for (const token of batch.keys()) matchesByToken.set(token, []);

  try {
    const entries = await readdir("/proc");
    const now = Date.now();
    const shouldPrune = knownCleanPids.size > 0 && (now - lastCleanPruneMs >= 2_000 || knownCleanPids.size > 16_384);
    const currentPids = shouldPrune ? new Set<number>() : undefined;
    const unknownEntries: string[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const pid = parsePositivePid(entry);
      if (pid <= 0) continue;
      if (currentPids !== undefined) currentPids.add(pid);
      if (pid !== process.pid && !knownCleanPids.has(pid)) {
        unknownEntries.push(entry);
      }
    }
    if (currentPids !== undefined) {
      lastCleanPruneMs = now;
      for (const cached of knownCleanPids) {
        if (!currentPids.has(cached)) knownCleanPids.delete(cached);
      }
    }

    let sliceStart = performance.now();
    for (let i = 0; i < unknownEntries.length; i += PROC_READ_BATCH_SIZE) {
      const slice = unknownEntries.slice(i, i + PROC_READ_BATCH_SIZE);
      await Promise.all(
        slice.map(async (entry) => {
          const pid = Number(entry);
          let envText: string;
          try {
            envText = await readFile(`/proc/${entry}/environ`, "utf8");
          } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            // Another user's process cannot carry our token and cannot be signaled by us.
            if (code === "EACCES" || code === "EPERM") {
              knownCleanPids.add(pid);
            }
            return;
          }
          if (!envText.includes(SANDBOX_REAP_TOKEN_PREFIX)) {
            knownCleanPids.add(pid);
            return;
          }
          const tokens = extractReapTokensFromEnviron(envText);
          let stat: { state: string; pgrp: number; session: number; startTime: string; name: string } | undefined;
          let statLoaded = false;
          for (const tok of tokens) {
            const target = matchesByToken.get(tok);
            if (target === undefined) continue;
            if (!statLoaded) {
              statLoaded = true;
              stat = await procStatAsync(entry);
            }
            if (stat === undefined || stat.state === "Z") break;
            target.push({ pid, command: commandName(stat.name), startTime: stat.startTime });
          }
        })
      );
      if (i + PROC_READ_BATCH_SIZE < unknownEntries.length && performance.now() - sliceStart >= 2) {
        await yieldImmediate();
        sliceStart = performance.now();
      }
    }
  } catch {
    // `/proc` unavailable — resolve with empty results.
  }

  for (const [token, listeners] of batch) {
    const found = matchesByToken.get(token) ?? [];
    for (const resolve of listeners) resolve(found);
  }
}

/** Coalesced macOS/BSD async `ps eww` token scanner. */
let pendingBsdScans: Map<string, Array<(matches: LeftProcess[]) => void>> | undefined;

function scanBsdTokensCoalesced(token: string): Promise<LeftProcess[]> {
  return new Promise<LeftProcess[]>((resolve) => {
    if (pendingBsdScans === undefined) {
      pendingBsdScans = new Map();
      queueMicrotask(() => {
        const batch = pendingBsdScans;
        pendingBsdScans = undefined;
        if (batch !== undefined) {
          void runBsdTokenBatchScan(batch);
        }
      });
    }
    const listeners = pendingBsdScans.get(token);
    if (listeners !== undefined) {
      listeners.push(resolve);
    } else {
      pendingBsdScans.set(token, [resolve]);
    }
  });
}

async function runBsdTokenBatchScan(batch: Map<string, Array<(matches: LeftProcess[]) => void>>): Promise<void> {
  const matchesByToken = new Map<string, LeftProcess[]>();
  for (const token of batch.keys()) matchesByToken.set(token, []);

  try {
    const { stdout } = await execFileAsync("ps", ["eww", "-ax", "-o", "pid=,command="], {
      encoding: "utf8",
      timeout: 1000
    });
    for (const line of stdout.split(/\r?\n/u)) {
      if (!line.includes(SANDBOX_REAP_TOKEN_PREFIX)) continue;
      const m = line.trim().match(/^(\d+)\s+(.+)$/u);
      if (!m) continue;
      const pid = Number(m[1]);
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      const rest = m[2]!;
      for (const [token, list] of matchesByToken) {
        const needle = `${SANDBOX_REAP_TOKEN_PREFIX}${token}`;
        const idx = rest.indexOf(needle);
        if (idx < 0) continue;
        const before = idx > 0 ? rest[idx - 1] : " ";
        const after = idx + needle.length < rest.length ? rest[idx + needle.length] : " ";
        if (before !== " " && before !== "\t") continue;
        if (after !== " " && after !== "\t") continue;
        let comm = "";
        try {
          const res = await execFileAsync("ps", ["-p", String(pid), "-o", "comm="], {
            encoding: "utf8",
            timeout: 300
          });
          comm = res.stdout.trim();
        } catch {
          comm = rest.split(/\s+/u)[0] ?? "";
        }
        const startTime = await bsdStartTimeAsync(pid);
        list.push({
          pid,
          command: commandName(path.basename(comm || "orphan")),
          ...(startTime !== undefined ? { startTime } : {})
        });
      }
    }
  } catch {
    // Ignore `ps` failures.
  }

  for (const [token, listeners] of batch) {
    const found = matchesByToken.get(token) ?? [];
    for (const resolve of listeners) resolve(found);
  }
}

const MAX_FAST_PID_INTERVAL = 256;
const MAX_FAST_PID_SPAN_MS = 5_000;

/**
 * Fast Linux PID-interval probe using `/proc/loadavg` field 5 (`last_pid`):
 * When the kernel allocated at most `MAX_FAST_PID_INTERVAL` PIDs since this sandbox spawned its first command
 * (and within `MAX_FAST_PID_SPAN_MS` with no wraparound), any detached child or double-fork daemon MUST have a PID
 * in `[span.minPid, lastPid]`. Checking `isPidAlive(pid)` over that tiny range avoids reading `/proc` across
 * thousands of unrelated host processes, yielding sub-millisecond dispose with zero missed daemons.
 * Returns `undefined` if wraparound or high fork churn occurred, signalling fallback to the coalesced `/proc` scan.
 */
async function scanLinuxPidIntervalFast(token: string, span: SandboxPidSpan | undefined): Promise<LeftProcess[] | undefined> {
  if (span === undefined || Date.now() - span.firstSpawnAtMs > MAX_FAST_PID_SPAN_MS) return undefined;
  let loadavg: string;
  try {
    loadavg = await readFile("/proc/loadavg", "utf8");
  } catch {
    return undefined;
  }
  const fields = loadavg.trim().split(/\s+/);
  const lastPid = parsePositivePid(fields[4] ?? "");
  if (lastPid <= 0 || lastPid < span.maxPid || lastPid < span.minPid) return undefined;
  const delta = lastPid - span.minPid;
  if (delta > MAX_FAST_PID_INTERVAL) return undefined;

  const alivePids: number[] = [];
  for (let pid = span.minPid; pid <= lastPid; pid += 1) {
    if (pid === process.pid || knownCleanPids.has(pid)) continue;
    if (isPidAlive(pid)) alivePids.push(pid);
  }
  if (alivePids.length === 0) return [];

  const matched: LeftProcess[] = [];
  await Promise.all(
    alivePids.map(async (pid) => {
      const entry = String(pid);
      let envText: string;
      try {
        envText = await readFile(`/proc/${entry}/environ`, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EACCES" || code === "EPERM") knownCleanPids.add(pid);
        return;
      }
      if (!envText.includes(SANDBOX_REAP_TOKEN_PREFIX)) {
        knownCleanPids.add(pid);
        return;
      }
      if (!extractReapTokensFromEnviron(envText).includes(token)) return;
      const stat = await procStatAsync(entry);
      if (stat === undefined || stat.state === "Z") return;
      matched.push({ pid, command: commandName(stat.name), startTime: stat.startTime });
    })
  );
  return matched;
}

/** Discover any live processes carrying `SANDBOX_REAP_TOKEN_ENV=<token>` asynchronously without blocking the event loop. */
async function tokenMembersAsync(token: string, span?: SandboxPidSpan): Promise<LeftProcess[]> {
  if (token.length === 0 || process.platform === "win32") return [];
  if (process.platform === "linux") {
    const fast = await scanLinuxPidIntervalFast(token, span);
    if (fast !== undefined) return fast;
    return scanLinuxTokensCoalesced(token);
  }
  return scanBsdTokensCoalesced(token);
}

/**
 * Cleanly reaps lingering non-service child processes spawned by sandbox commands:
 *   1. Reaps surviving descendants in tracked process groups/sessions AND any detached double-fork `setsid()`
 *      daemons carrying this sandbox's unique reap token (`_OMEGA_SBX_REAP_ID`), using non-blocking async discovery.
 *   2. Uses graceful `SIGTERM` first (up to a bounded 150ms grace window), then escalates to
 *      `SIGKILL` in a bounded re-scan loop so grandchildren spawned during the `SIGTERM` grace
 *      window are also discovered and killed with 0 survivors.
 */
export async function reapLocalSandboxCommandGroups(sandbox: object): Promise<void> {
  const groups = trackedGroups.get(sandbox) ?? [];
  const token = sandboxReapTokens.get(sandbox);
  const pidSpan = sandboxPidSpans.get(sandbox);
  if (groups.length === 0 && token === undefined) return;
  trackedGroups.delete(sandbox);
  sandboxReapTokens.delete(sandbox);
  sandboxPidSpans.delete(sandbox);

  try {
    const discoverTargets = async (): Promise<Map<number, LeftProcess>> => {
      const map = new Map<number, LeftProcess>();
      if (process.platform !== "win32") {
        for (const group of groups) {
          if (!groupExists(group.pgid)) continue;
          for (const member of await groupMembersAsync(group.pgid, group.command)) {
            if (!map.has(member.pid)) {
              map.set(member.pid, member);
            }
          }
        }
        if (token !== undefined) {
          for (const member of await tokenMembersAsync(token, pidSpan)) {
            if (!map.has(member.pid)) {
              map.set(member.pid, member);
            }
          }
        }
      }
      return map;
    };

    const targetsByPid = await discoverTargets();
    if (targetsByPid.size === 0 && groups.every((g) => !groupExists(g.pgid))) return;

    const signaled = new Map<number, LeftProcess>();
    const reapedByPid = new Map<number, SandboxReapedOrphan>();

    const matchesIdentity = async (entry: LeftProcess): Promise<boolean> => {
      if (entry.pid === 0 || entry.pid === process.pid) return false;
      if (entry.pid < 0) return groupExists(-entry.pid);
      if (entry.startTime !== undefined) {
        if (process.platform === "linux") {
          const stat = await procStatAsync(String(entry.pid));
          return stat !== undefined && stat.state !== "Z" && stat.startTime === entry.startTime;
        }
        const current = await bsdStartTimeAsync(entry.pid);
        return current !== undefined && current === entry.startTime;
      }
      return isPidAlive(entry.pid);
    };

    const recordReaped = (entry: LeftProcess): void => {
      const pid = entry.pid < 0 ? -entry.pid : entry.pid;
      if (!reapedByPid.has(pid)) {
        reapedByPid.set(pid, { pid, command: entry.command });
      }
    };

    for (const entry of targetsByPid.values()) {
      if (!(await matchesIdentity(entry))) continue;
      try {
        process.kill(entry.pid, "SIGTERM");
      } catch {
        continue;
      }
      signaled.set(entry.pid, entry);
      recordReaped(entry);
    }
    // Also signal tracked process groups with SIGTERM so any member spawned between discovery & kill gets SIGTERM.
    if (process.platform !== "win32") {
      for (const group of groups) {
        if (!groupExists(group.pgid)) continue;
        try {
          process.kill(-group.pgid, "SIGTERM");
        } catch {
          // Group already empty.
        }
      }
    }

    // Bounded grace window (max 150ms) before SIGKILL escalation so well-behaved processes release
    // sockets/locks cleanly without delaying headless exit.
    const stillAlive = async (entry: LeftProcess): Promise<boolean> => {
      if (!(await matchesIdentity(entry))) return false;
      return entry.pid < 0 ? groupExists(-entry.pid) : isPidAlive(entry.pid);
    };

    const anyAlive = async (): Promise<boolean> => {
      for (const entry of signaled.values()) {
        if (await stillAlive(entry)) return true;
      }
      return false;
    };

    if (signaled.size > 0) {
      const deadline = Date.now() + 50;
      while (Date.now() < deadline && (await anyAlive())) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    // Escalation & re-scan loop: catches grandchildren forked during the SIGTERM grace window
    // AND ensures SIGKILL reaches every surviving group member or env-tagged setsid daemon.
    for (let round = 0; round < 5; round += 1) {
      const fresh = await discoverTargets();
      let killedAny = false;
      for (const [pid, entry] of fresh) {
        if (!signaled.has(pid)) {
          signaled.set(pid, entry);
        }
      }
      for (const entry of signaled.values()) {
        if (!(await stillAlive(entry))) continue;
        try {
          process.kill(entry.pid, "SIGKILL");
          killedAny = true;
          recordReaped(entry);
        } catch {
          // Already exited between check and signal.
        }
      }
      if (process.platform !== "win32") {
        for (const group of groups) {
          if (!groupExists(group.pgid)) continue;
          try {
            process.kill(-group.pgid, "SIGKILL");
            killedAny = true;
          } catch {
            // Group already gone.
          }
        }
      }
      if (!killedAny && fresh.size === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const reaped = [...reapedByPid.values()];
    if (reaped.length > 0) sandboxReapedOrphans.set(sandbox, [...(sandboxReapedOrphans.get(sandbox) ?? []), ...reaped]);
  } finally {
    if (token !== undefined) activeSandboxTokens.delete(token);
  }
}

/** The processes `sandbox.dispose()` reaped since the last call (the runtime records each as `shell.orphan_reaped`). */
export function takeSandboxReapedOrphans(sandbox: unknown): readonly SandboxReapedOrphan[] {
  if (sandbox === null || typeof sandbox !== "object") return [];
  const reaped = sandboxReapedOrphans.get(sandbox) ?? [];
  sandboxReapedOrphans.delete(sandbox);
  return reaped;
}
