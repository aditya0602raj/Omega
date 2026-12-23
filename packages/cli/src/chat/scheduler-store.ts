/**
 * Phase V slice 1 — file-backed persistence for scheduled tasks (so a schedule survives a restart). Reads/writes a
 * single JSON array at `<workspaceRoot>/.omega/scheduled-tasks.json`, matching the chat-memory store convention.
 * Only a missing file reads as empty; a corrupt one is quarantined as <file>.corrupt-<ts> (data kept) and recorded on lastCorruption.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { CorruptStoreFileError, readJsonFileOrQuarantine, withFileLockSync, writeFileAtomicSync } from "@omega/core";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import { InMemoryScheduledTaskStore, type ScheduledTask, type ScheduledTaskStore } from "./scheduler.js";

export function resolveScheduledTaskStorePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".omega", "scheduled-tasks.json");
}

/**
 * Whether the workspace's own `.omega` stores (scheduled tasks, forged tools) may be read and acted on: only in a
 * folder the operator trusted (`directoryTrustAllowsRelaxations`, the one trust predicate: true only for a verified
 * `trusted` decision). A cloned repository can ship these files, so in an undecided or reduced folder, or one whose
 * trust log does not verify, nothing in them is loaded, run, fetched or mounted. Read fresh on every call.
 */
export function workspaceOmegaStoresTrusted(input: { readonly workspaceRoot: string; readonly env?: NodeJS.ProcessEnv }): boolean {
  return directoryTrustAllowsRelaxations({ workspaceRoot: input.workspaceRoot, env: input.env ?? process.env });
}

/** The one notice an untrusted folder with `.omega` scheduled tasks or forged tools gets, or undefined when it has none. */
export function workspaceOmegaWithheldNotice(workspaceRoot: string): string | undefined {
  const files = [resolveScheduledTaskStorePath(workspaceRoot), path.join(workspaceRoot, ".omega", "forged-tools.json")];
  if (!files.some((file) => existsSync(file))) return undefined;
  return "This folder has scheduled tasks or forged tools under .omega. Omega does not load them in a folder you have not trusted; trust it (/trust, or omega chat --trust-directory trusted) to load them.";
}

/** Session-only schedules for workspaces that are not trusted, by resolved root: not read from or written to `.omega`. */
const untrustedSessionSchedules = new Map<string, InMemoryScheduledTaskStore>();

/**
 * The scheduled-task store a chat surface uses for `workspaceRoot`. In a trusted folder it is the workspace file
 * (`.omega/scheduled-tasks.json`); a schedule created in this process while the folder was not trusted is added to
 * the file once the folder is trusted. In any other folder it is a session-only store: the file is not read, so its
 * tasks do not fire and its monitors do not run, and nothing is written into it.
 */
export function workspaceScheduledTaskStore(workspaceRoot: string, env?: NodeJS.ProcessEnv): ScheduledTaskStore {
  const key = path.resolve(workspaceRoot);
  if (!workspaceOmegaStoresTrusted({ workspaceRoot, env: env ?? process.env })) {
    let session = untrustedSessionSchedules.get(key);
    if (session === undefined) {
      session = new InMemoryScheduledTaskStore();
      untrustedSessionSchedules.set(key, session);
    }
    return session;
  }
  const file = new FileScheduledTaskStore(resolveScheduledTaskStorePath(workspaceRoot));
  const session = untrustedSessionSchedules.get(key);
  if (session !== undefined) {
    untrustedSessionSchedules.delete(key);
    const carried = session.load();
    try {
      if (carried.length > 0) file.mutate((held) => [...held, ...carried.filter((task) => !held.some((other) => other.id === task.id))]);
    } catch { /* not saved */ }
  }
  return file;
}

export class FileScheduledTaskStore implements ScheduledTaskStore {
  /** Set when the last load() found and quarantined a corrupt file. */
  lastCorruption?: CorruptStoreFileError;
  constructor(private readonly file: string) {}

  load(): readonly ScheduledTask[] {
        let parsed: unknown;
    try {
      parsed = readJsonFileOrQuarantine(this.file);
    } catch (e) {
      if (!(e instanceof CorruptStoreFileError)) throw e;
      this.lastCorruption = e; // moved aside, never overwritten; chat keeps running with an empty list
      return [];
    }
    return Array.isArray(parsed) ? (parsed as ScheduledTask[]) : [];
  }

  /** `mutate` for a caller that has nobody to tell: a failed write must not crash the live session. */
  save(tasks: readonly ScheduledTask[]): void {
    try { this.mutate(() => tasks); } catch { /* not saved */ }
  }

  mutate(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]): readonly ScheduledTask[] {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true }); // the lock lies beside the file
      return withFileLockSync(`${this.file}.lock`, () => {
        // load() moves a corrupt file aside first, so its bytes are never written over.
        const held = this.load();
        const next = change(held);
        if (next !== held) writeFileAtomicSync(this.file, JSON.stringify(next, null, 2));
        return next;
      }, { timeoutMs: 1_000 });
    } catch (error) {
      throw new Error(`Omega cannot save .omega/scheduled-tasks.json (${whyNotSaved(error)})`, { cause: error });
    }
  }
}

function whyNotSaved(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOSPC" || code === "EDQUOT") return "the disk is full";
  if (code === "EROFS") return "the disk is read-only";
  if (code === "EACCES" || code === "EPERM") return "no permission to write there";
  return code ?? (message.startsWith("Timed out") ? "another Omega window is using it" : "it could not be written");
}
