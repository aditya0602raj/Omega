import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomically } from "../memory-file-lock.js";
import type { MemoryRecord, MemoryScope } from "../types.js";
import { type DreamCycleOptions, DreamingError, type DreamUndoSnapshot } from "./types.js";

/**
 * What a running dream is about to change, written before it changes it. A finished dream saves its receipt and drops this; a dream that was stopped
 * leaves it, and it is then all a rollback needs. Each dream has a folder of its own beside the undo copies, sealed like them, with one file per step,
 * so an erase of a memory removes the files that hold it while the dream still runs.
 */

/** A change of one kind to one record. `gone` records left the list: parked ones can be brought back by the store, removed ones only from the copy. */
export type DreamChangeKind = "update" | "tombstone" | "purge";

export interface DreamChangesHeader {
  readonly dreamId: string;
  readonly startedAt: string;
  readonly trigger?: DreamCycleOptions["trigger"];
  readonly actorId?: string;
  readonly scope?: MemoryScope;
  readonly maxCostUsd: number;
  readonly maxTokens: number;
  readonly recordCount: number;
  readonly tokenEstimate: number;
  readonly priorStateSha256: string;
  readonly priorErasedRecordIds: readonly string[];
  readonly storeFilePath?: string;
}

type DreamChangesStep =
  | { readonly kind: DreamChangeKind; readonly before: MemoryRecord }
  | { readonly id: string; readonly afterSha256: string };

export interface DreamChange {
  readonly kind: DreamChangeKind;
  /** The record before the dream. */
  readonly before: MemoryRecord;
  /** The record as the dream left it; absent when the dream stopped before it could note that. */
  readonly afterSha256?: string;
}

/** Where the folders are, and how the undo copies beside them are sealed. */
export interface DreamChangesFiles {
  readonly dir: string;
  seal(plain: string): Promise<string>;
  unseal(raw: string, filePath: string): Promise<unknown>;
}

const SUFFIX = ".open";
const HEADER = "header.enc";

function folderName(dreamId: string): string {
  return `${dreamId.replace(/[^A-Za-z0-9._-]/g, "_")}${SUFFIX}`;
}

/** The last thing noted about each record, by id. */
function changesOf(steps: readonly DreamChangesStep[]): ReadonlyMap<string, DreamChange> {
  const changes = new Map<string, DreamChange>();
  for (const step of steps) {
    if ("before" in step) {
      changes.set(step.before.id, { kind: step.kind, before: step.before });
    } else {
      const change = changes.get(step.id);
      if (change !== undefined) changes.set(step.id, { ...change, afterSha256: step.afterSha256 });
    }
  }
  return changes;
}

/** A dream that has to be undoable stops here. `dreamId`: not all of it could be taken back, so a rollback of that dream has to finish it. */
export function dreamUndoTooLarge(dreamId?: string): DreamingError {
  return new DreamingError(
    "DREAM_UNDO_TOO_LARGE",
    `The dream was stopped: it would change more memories than one undo can hold (4 MiB). ${
      dreamId === undefined
        ? "The memories are as they were before it."
        : `Not everything it had changed could be taken back; roll back dream "${dreamId}" to finish that.`
    }`,
    dreamId === undefined ? undefined : { dreamId },
  );
}
/** Erases the running dreams of this process make themselves: their own copies are kept, so a rollback can bring the records back. */
const ownPurges = new Map<string, ReadonlySet<string>>();

export class DreamChanges {
  private readonly steps: DreamChangesStep[] = [];
  private readonly folder: string | undefined;
  private started = false;
  private readonly copied = new Set<string>();
  private bytes = 0;

  constructor(
    readonly header: DreamChangesHeader,
    private readonly prior: ReadonlyMap<string, MemoryRecord>,
    private readonly files?: DreamChangesFiles,
    /** The most the copies may add up to; without it a dream runs on and has no undo in the end. */
    private readonly maxBytes?: number,
  ) {
    this.folder =
      files === undefined ? undefined : path.join(files.dir, folderName(header.dreamId));
  }

  /** Call before the first change of any kind. */
  async start(): Promise<void> {
    if (this.started) return;
    if (this.files !== undefined && this.folder !== undefined) {
      await mkdir(this.files.dir, { recursive: true });
      await rm(this.folder, { recursive: true, force: true });
      await mkdir(this.folder);
      await this.write(HEADER, this.header);
    }
    this.started = true;
  }

  /** Keep what `ids` are now. A record the dream made itself has no copy: taking the dream back removes it. */
  async before(kind: DreamChangeKind, ids: readonly string[]): Promise<void> {
    this.count(ids);
    await this.start();
    for (const id of ids) {
      const before = this.prior.get(id);
      if (before !== undefined) await this.add({ kind, before });
    }
  }

  async after(id: string, afterSha256: string): Promise<void> {
    if (this.prior.has(id)) await this.add({ id, afterSha256 });
  }

  /** Run a purge of `ids`, keeping their copies: the store tells every receipt file of an erase, this one included. */
  async whilePurging<T>(ids: readonly string[], work: () => Promise<T>): Promise<T> {
    if (this.folder === undefined) return work();
    ownPurges.set(this.folder, new Set(ids));
    try {
      return await work();
    } finally {
      ownPurges.delete(this.folder);
    }
  }

  changes(): ReadonlyMap<string, DreamChange> {
    return changesOf(this.steps);
  }

  get changed(): boolean {
    return this.started;
  }

  async drop(): Promise<void> {
    if (this.folder !== undefined && this.started)
      await rm(this.folder, { recursive: true, force: true });
  }

  private count(ids: readonly string[]): void {
    if (this.maxBytes === undefined) return;
    for (const id of ids) {
      const before = this.prior.get(id);
      if (before === undefined || this.copied.has(id)) continue;
      this.copied.add(id);
      this.bytes += Buffer.byteLength(JSON.stringify(before), "utf8");
    }
    if (this.bytes > this.maxBytes) throw dreamUndoTooLarge();
  }
  private async add(step: DreamChangesStep): Promise<void> {
    this.steps.push(step);
    await this.write(`${String(this.steps.length).padStart(8, "0")}.enc`, step);
  }

  private async write(name: string, value: unknown): Promise<void> {
    if (this.files === undefined || this.folder === undefined) return;
    await writeFileAtomically(
      path.join(this.folder, name),
      await this.files.seal(JSON.stringify(value)),
    );
  }
}

async function entries(dir: string): Promise<readonly string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

async function readEntry(files: DreamChangesFiles, filePath: string): Promise<unknown> {
  try {
    return await files.unseal(await readFile(filePath, "utf8"), filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The dreams that left their changes behind, newest first. A folder that cannot be read is not a dream anybody can roll back, so it is left out. */
export async function openDreamChanges(
  files: DreamChangesFiles,
): Promise<readonly DreamChangesHeader[]> {
  const found: DreamChangesHeader[] = [];
  for (const name of await entries(files.dir)) {
    if (!name.endsWith(SUFFIX)) continue;
    const header = (await readEntry(files, path.join(files.dir, name, HEADER)).catch(
      () => undefined,
    )) as DreamChangesHeader | undefined;
    if (
      typeof header?.dreamId === "string" &&
      folderName(header.dreamId) === name &&
      typeof header.startedAt === "string"
    )
      found.push(header);
  }
  return found.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

export async function readDreamChanges(
  files: DreamChangesFiles,
  dreamId: string,
): Promise<ReadonlyMap<string, DreamChange>> {
  const folder = path.join(files.dir, folderName(dreamId));
  const steps: DreamChangesStep[] = [];
  for (const name of await entries(folder)) {
    if (!/^\d{8}\.enc$/u.test(name)) continue;
    const step = await readEntry(files, path.join(folder, name));
    if (step !== undefined) steps.push(step as DreamChangesStep);
  }
  return changesOf(steps);
}

export async function dropDreamChanges(files: DreamChangesFiles, dreamId: string): Promise<void> {
  await rm(path.join(files.dir, folderName(dreamId)), { recursive: true, force: true });
}

/** Remove every copy of `erasedId`, unless a dream of this process is the one that removes it now. */
export async function eraseFromDreamChanges(
  files: DreamChangesFiles,
  erasedId: string,
): Promise<void> {
  for (const name of await entries(files.dir)) {
    const folder = path.join(files.dir, name);
    if (!name.endsWith(SUFFIX) || ownPurges.get(folder)?.has(erasedId) === true) continue;
    for (const entry of await entries(folder)) {
      if (!/^\d{8}\.enc$/u.test(entry)) continue;
      const filePath = path.join(folder, entry);
      const step = (await readEntry(files, filePath)) as DreamChangesStep | undefined;
      if (step !== undefined && ("before" in step ? step.before.id : step.id) === erasedId)
        await rm(filePath, { force: true });
    }
  }
}

/** The undo of a dream that did not finish, from its changes and the records there are now; `undefined` when nothing of it is left to take back. */
export function undoOfDreamChanges(
  header: DreamChangesHeader,
  changes: ReadonlyMap<string, DreamChange>,
  now: {
    readonly records: readonly MemoryRecord[];
    readonly erasedIds: ReadonlySet<string>;
    readonly erasureCounts: ReadonlyMap<string, number> | undefined;
    sha256(record: MemoryRecord): string;
  },
): DreamUndoSnapshot | undefined {
  const current = new Map(now.records.map((record) => [record.id, record]));
  const priorErased = new Set(header.priorErasedRecordIds);
  const addedRecordIds = now.records
    .filter((record) => record.metadata?.["dreamId"] === header.dreamId && !changes.has(record.id))
    .map((record) => record.id);
  const priorRecords: MemoryRecord[] = [];
  const updatedRecordIds: string[] = [];
  const tombstonedRecordIds: string[] = [];
  const purgedRecordIds: string[] = [];
  const erasedByDreamRecordIds: string[] = [];
  const updatedRecordAfterSha256: Record<string, string> = {};
  const erasedByDreamCounts: Record<string, number> = {};
  for (const [id, change] of changes) {
    const record = current.get(id);
    if (record !== undefined) {
      const sha256 = now.sha256(record);
      if (sha256 === now.sha256(change.before)) continue; // the dream stopped before it changed this one
      // A dream never changes what a memory says: a record it left without a note is the dream's only when that still holds.
      if (change.afterSha256 === undefined && record.content !== change.before.content) continue;
      updatedRecordIds.push(id);
      updatedRecordAfterSha256[id] = change.afterSha256 ?? sha256;
    } else if (change.kind === "tombstone") {
      tombstonedRecordIds.push(id);
    } else if (change.kind === "purge") {
      purgedRecordIds.push(id);
      if (now.erasedIds.has(id) && !priorErased.has(id)) {
        erasedByDreamRecordIds.push(id);
        const count = now.erasureCounts?.get(id);
        if (count !== undefined) erasedByDreamCounts[id] = count;
      }
    } else {
      continue; // changed by the dream and removed by somebody else since
    }
    priorRecords.push(change.before);
  }
  if (addedRecordIds.length === 0 && priorRecords.length === 0) return undefined;
  return {
    capturedAt: header.startedAt,
    priorStateSha256: header.priorStateSha256,
    ...(header.storeFilePath !== undefined ? { storeFilePath: header.storeFilePath } : {}),
    priorRecords,
    addedRecordIds,
    updatedRecordIds,
    tombstonedRecordIds,
    purgedRecordIds,
    updatedRecordAfterSha256,
    priorErasedRecordIds: header.priorErasedRecordIds,
    erasedByDreamRecordIds,
    ...(now.erasureCounts !== undefined ? { erasedByDreamCounts } : {}),
  };
}
