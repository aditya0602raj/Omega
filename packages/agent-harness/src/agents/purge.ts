import { acquireProcessClaim, ProcessClaimBusyError, withFileLock } from "@omega/core";
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { memoryScopePaths } from "./memory.js";
import { sessionPaths } from "./session-store.js";
import { validateSessionId } from "./session-run.js";

const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
const SCOPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PURGE_LOCK_WAIT_MS = 10_000;
const PURGE_LOCK_STALE_MS = 120_000;

/** Options controlling session copy scrubbing during `purgeOmegaAgentMemory`. */
export interface PurgeOmegaAgentMemoryOptions {
  /** Skip scrubbing recalled copies from persisted session records and emit an explicit disclosure. */
  readonly keepSessionCopies?: boolean;
}

export interface OmegaAgentPurgeResult {
  readonly kind: "session" | "memory";
  readonly name: string;
  readonly removed: boolean;
  readonly files: number;
  readonly scrubbedSessions?: readonly string[];
  readonly tombstonedCopies?: number;
  readonly busySessions?: readonly string[];
  readonly partial?: boolean;
  readonly keptSessionCopies?: boolean;
  readonly disclosure?: string;
}

const PURGE_TOMBSTONE = "[PURGED MEMORY RECORD]";
const KEEP_COPIES_DISCLOSURE = "Session records were kept (--keep-session-copies); previously recalled note copies may remain in existing session transcripts.";

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function owned(info: { readonly uid?: number }, file: string): void {
  if (info.uid !== undefined && uid !== undefined && info.uid !== uid) throw new Error(`refusing to purge foreign-owned path ${file}`);
}

/** Refuse links, hard links and special files before deleting anything under an Agent-owned tree. */
async function validateTree(root: string): Promise<number> {
  const info = await lstat(root);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`refusing to purge unsafe path ${root}`);
  owned(info, root);
  let files = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    const child = await lstat(file);
    if (child.isSymbolicLink()) throw new Error(`refusing to purge symlink ${file}`);
    if (child.isDirectory()) files += await validateTree(file);
    else if (child.isFile()) {
      if (child.nlink !== 1) throw new Error(`refusing to purge hard-linked file ${file}`);
      owned(child, file);
      files += 1;
    } else throw new Error(`refusing to purge special file ${file}`);
  }
  return files;
}

/** Check every directory component before using a path below it. lstat on a child alone follows a parent symlink. */
async function existingPrivateChain(chain: readonly string[]): Promise<boolean> {
  for (const pathname of chain) {
    const info = await lstat(pathname).catch((error: unknown) => code(error) === "ENOENT" ? undefined : Promise.reject(error));
    if (info === undefined) return false;
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`refusing to purge unsafe path ${pathname}`);
    owned(info, pathname);
  }
  return true;
}

async function validatePrivateFile(pathname: string): Promise<void> {
  const info = await lstat(pathname).catch((error: unknown) => code(error) === "ENOENT" ? undefined : Promise.reject(error));
  if (info === undefined) return;
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw new Error(`refusing to purge unsafe path ${pathname}`);
  owned(info, pathname);
}

async function removeTree(root: string): Promise<number> {
  const files = await validateTree(root);
  await rm(root, { recursive: true, force: false });
  return files;
}

async function prepareWorkspace(workspaceRoot: string): Promise<string> {
  const root = await realpath(workspaceRoot);
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("--workspace must be an existing real directory");
  return root;
}

/** Remove one named session, refusing an active process claim and unsafe filesystem aliases. */
export async function purgeOmegaAgentSession(workspaceRoot: string, sessionId: string): Promise<OmegaAgentPurgeResult> {
  const root = await prepareWorkspace(workspaceRoot);
  const id = validateSessionId(sessionId);
  const paths = sessionPaths(root, id);
  if (!(await existingPrivateChain(paths.chain))) return { kind: "session", name: id, removed: false, files: 0 };
  let claim: ReturnType<typeof acquireProcessClaim> | undefined;
  try {
    try { claim = acquireProcessClaim(paths.claim); }
    catch (error) {
      if (error instanceof ProcessClaimBusyError) throw new Error(`session ${id} is busy (${error.reason}); wait for it to finish before purging`);
      throw error;
    }
    const files = await removeTree(paths.dir);
    return { kind: "session", name: id, removed: true, files };
  } finally {
    claim?.release();
  }
}

async function readPurgedMemorySnippets(recordsPath: string): Promise<string[]> {
  try {
    await validatePrivateFile(recordsPath);
    const raw = await readFile(recordsPath, "utf8");
    const parsed = JSON.parse(raw) as { readonly records?: readonly { readonly content?: unknown; readonly id?: unknown }[] };
    const snippets: string[] = [];
    if (Array.isArray(parsed?.records)) {
      for (const rec of parsed.records) {
        if (rec && typeof rec === "object") {
          const content = Object.hasOwn(rec, "content") ? rec.content : undefined;
          if (typeof content === "string" && content.trim().length > 0) snippets.push(content.trim());
        }
      }
    }
    return [...new Set(snippets)].sort((a, b) => b.length - a.length);
  } catch {
    return [];
  }
}

function scrubRecalledText(value: unknown, snippets: readonly string[]): { readonly value: unknown; readonly count: number } {
  if (typeof value === "string") {
    let next = value;
    let count = 0;
    for (const snippet of snippets) {
      if (snippet.length > 0 && next.includes(snippet)) {
        const parts = next.split(snippet);
        count += parts.length - 1;
        next = parts.join(PURGE_TOMBSTONE);
      }
    }
    return { value: next, count };
  }
  if (Array.isArray(value)) {
    let total = 0;
    const mapped = value.map((item) => {
      const res = scrubRecalledText(item, snippets);
      total += res.count;
      return res.value;
    });
    return { value: mapped, count: total };
  }
  if (value !== null && typeof value === "object") {
    let total = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const res = scrubRecalledText(v, snippets);
      total += res.count;
      out[k] = res.value;
    }
    return { value: out, count: total };
  }
  return { value, count: 0 };
}

/**
 * Tombstone recalled copies only where conversation text lives: each history message's content (a string or
 * the `text` of its text parts) and the string values of assistant tool-call arguments. Roles, ids, tool names,
 * config, fingerprints and every other structural field stay byte-identical, so a short note (e.g. "user")
 * can never rewrite a field the session schema relies on and leave the session unresumable.
 */
function scrubSessionHistory(state: Record<string, unknown>, snippets: readonly string[]): { readonly value: Record<string, unknown>; readonly count: number } {
  const history = Object.hasOwn(state, "history") ? state["history"] : undefined;
  if (!Array.isArray(history)) return { value: state, count: 0 };
  let total = 0;
  const scrubContent = (content: unknown): unknown => {
    if (typeof content === "string") {
      const res = scrubRecalledText(content, snippets);
      total += res.count;
      return res.value;
    }
    if (!Array.isArray(content)) return content;
    return content.map((part: unknown) => {
      if (part === null || typeof part !== "object" || Array.isArray(part) || !Object.hasOwn(part, "text")) return part;
      const text = (part as Record<string, unknown>)["text"];
      if (typeof text !== "string") return part;
      const res = scrubRecalledText(text, snippets);
      total += res.count;
      return res.count > 0 ? { ...(part as Record<string, unknown>), text: res.value } : part;
    });
  };
  const nextHistory = history.map((message: unknown) => {
    if (message === null || typeof message !== "object" || Array.isArray(message)) return message;
    const record = message as Record<string, unknown>;
    const out: Record<string, unknown> = { ...record };
    if (Object.hasOwn(record, "content")) out["content"] = scrubContent(record["content"]);
    const toolCalls = Object.hasOwn(record, "toolCalls") ? record["toolCalls"] : undefined;
    if (Array.isArray(toolCalls)) {
      out["toolCalls"] = toolCalls.map((call: unknown) => {
        if (call === null || typeof call !== "object" || Array.isArray(call)) return call;
        const args = Object.hasOwn(call, "arguments") ? (call as Record<string, unknown>)["arguments"] : undefined;
        if (args === undefined) return call;
        const res = scrubRecalledText(args, snippets);
        total += res.count;
        return res.count > 0 ? { ...(call as Record<string, unknown>), arguments: res.value } : call;
      });
    }
    return out;
  });
  return total > 0 ? { value: { ...state, history: nextHistory }, count: total } : { value: state, count: 0 };
}

async function scrubSessionRecords(
  root: string,
  snippets: readonly string[]
): Promise<{ readonly scrubbedSessions: string[]; readonly tombstonedCopies: number; readonly busySessions: string[] }> {
  const scrubbedSessions: string[] = [];
  const busySessions: string[] = [];
  let tombstonedCopies = 0;
  if (snippets.length === 0) return { scrubbedSessions, tombstonedCopies, busySessions };
  const sessionsRoot = path.join(root, ".omega", "agents", "sessions");
  if (!(await existingPrivateChain([path.join(root, ".omega"), path.join(root, ".omega", "agents"), sessionsRoot]))) {
    return { scrubbedSessions, tombstonedCopies, busySessions };
  }
  const entries = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sessionDir = path.join(sessionsRoot, entry.name);
    const info = await lstat(sessionDir).catch(() => undefined);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) continue;
    owned(info, sessionDir);
    const claimPath = path.join(sessionDir, "claim.lock");
    const statePath = path.join(sessionDir, "state.json");
    let claim: ReturnType<typeof acquireProcessClaim> | undefined;
    try {
      claim = acquireProcessClaim(claimPath);
    } catch (error) {
      if (error instanceof ProcessClaimBusyError) {
        let label = entry.name;
        try {
          await validatePrivateFile(statePath);
          const parsed = JSON.parse(await readFile(statePath, "utf8")) as { readonly sessionId?: unknown; readonly id?: unknown };
          const sid = (Object.hasOwn(parsed, "sessionId") ? parsed.sessionId : undefined) ?? (Object.hasOwn(parsed, "id") ? parsed.id : undefined);
          if (typeof sid === "string" && sid.trim()) label = sid;
        } catch { /* fallback to dir name */ }
        busySessions.push(label);
        continue;
      }
      throw error;
    }
    try {
      await validatePrivateFile(statePath);
      const raw = await readFile(statePath, "utf8").catch((err: unknown) => code(err) === "ENOENT" ? undefined : Promise.reject(err));
      if (raw === undefined) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const scrubbed = scrubSessionHistory(parsed, snippets);
      if (scrubbed.count > 0) {
        const tmpPath = `${statePath}.purge.${process.pid}.tmp`;
        await writeFile(tmpPath, `${JSON.stringify(scrubbed.value, null, 2)}
`, { mode: 0o600 });
        await rename(tmpPath, statePath);
        const sid = (Object.hasOwn(parsed, "sessionId") ? parsed.sessionId : undefined) ?? (Object.hasOwn(parsed, "id") ? parsed.id : undefined);
        scrubbedSessions.push(typeof sid === "string" && sid.trim() ? sid : entry.name);
        tombstonedCopies += scrubbed.count;
      }
    } finally {
      claim.release();
    }
  }
  return { scrubbedSessions, tombstonedCopies, busySessions };
}

/** Remove one memory scope while holding the same lock as writers, taking over only a stale/crashed lock. */
export async function purgeOmegaAgentMemory(
  workspaceRoot: string,
  scope: string,
  options: PurgeOmegaAgentMemoryOptions = {}
): Promise<OmegaAgentPurgeResult> {
  if (!SCOPE_PATTERN.test(scope)) throw new Error("memory scope must be 1-64 of A-Z, a-z, 0-9, '_' or '-', starting with a letter or digit");
  const root = await prepareWorkspace(workspaceRoot);
  const paths = memoryScopePaths(root, scope);
  if (!(await existingPrivateChain(paths.chain))) return { kind: "memory", name: scope, removed: false, files: 0 };
  const keepSessionCopies = options.keepSessionCopies === true;
  try {
    // A live contender can briefly hold the lock's hard-linked publish temporary while this call is
    // waiting. Keep the safety check, but classify that lock artifact as busy rather than as user data.
    await validatePrivateFile(paths.writeLock);
    const removed = await withFileLock(paths.writeLock, async () => {
      // Re-check after acquiring the lock: a writer may have created the scope between the first check
      // and lock acquisition, and every parent must still be a real, user-owned directory.
      if (!(await existingPrivateChain(paths.chain))) return { removed: false, files: 0, snippets: [] as string[] };
      const snippets = keepSessionCopies ? [] : await readPurgedMemorySnippets(paths.records);
      const files = await removeTree(paths.dir);
      return { removed: true, files, snippets };
    }, { timeoutMs: PURGE_LOCK_WAIT_MS, staleMs: PURGE_LOCK_STALE_MS });
    if (!removed.removed) return { kind: "memory", name: scope, removed: false, files: 0 };
    if (keepSessionCopies) {
      return {
        kind: "memory",
        name: scope,
        removed: true,
        files: removed.files,
        keptSessionCopies: true,
        disclosure: KEEP_COPIES_DISCLOSURE
      };
    }
    const scrub = await scrubSessionRecords(root, removed.snippets);
    const partial = scrub.busySessions.length > 0;
    return {
      kind: "memory",
      name: scope,
      removed: true,
      files: removed.files,
      scrubbedSessions: scrub.scrubbedSessions,
      tombstonedCopies: scrub.tombstonedCopies,
      ...(scrub.busySessions.length > 0 ? { busySessions: scrub.busySessions } : {}),
      ...(partial ? { partial: true } : {})
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Timed out .*waiting for the lock/.test(message)) throw new Error(`memory scope ${scope} is busy; wait for its writer lock to clear before purging`);
    const lockArtifact = message === `refusing to purge hard-linked file ${paths.writeLock}`
      || message === `refusing to purge unsafe path ${paths.writeLock}`
      || message.startsWith(`refusing to purge hard-linked file ${paths.writeLock}.`)
      || message.startsWith(`refusing to purge unsafe path ${paths.writeLock}.`);
    if (code(error) === "ENOENT" || code(error) === "ENOTEMPTY" || /ENOENT|ENOTEMPTY/.test(message)
      || message === `refusing to purge unsafe path ${paths.dir}` || lockArtifact) {
      // A scope can disappear or be replaced between the chain check and lock acquisition. Keep the
      // safety reason in the message, but classify this transient root-level or lock-artifact race as busy.
      throw new Error(`memory scope ${scope} is busy; wait for its writer lock to clear before purging (${message})`);
    }
    throw error;
  }
}
