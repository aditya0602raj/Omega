import {
  FileDurableRunStore,
  FileWorkflowRunStore,
  InMemoryWorkflowRunStore,
  workflowRunExpiresAt,
  workflowRunsPastExpiry,
  type WorkflowRunRecord,
  SqliteDurableRunStore,
  SqliteWorkflowRunStore,
  expireWorkflowRunWaits,
  type DurableRunStore,
  type WorkflowRunStore
} from "@omega/core";
import { isSqliteStorePath } from "./delegated-work-artifact-store.js";

export async function durableRunStoreFromPath(storePath: string): Promise<DurableRunStore> {
  return isSqliteStorePath(storePath)
    ? SqliteDurableRunStore.open(storePath)
    : new FileDurableRunStore(storePath);
}

export async function workflowRunStoreFromPath(storePath: string): Promise<WorkflowRunStore> {
  const store = isSqliteStorePath(storePath)
    ? await SqliteWorkflowRunStore.open(storePath)
    : new FileWorkflowRunStore(storePath);
  // Every command that touches the run store marks the waits and approvals past their deadline as
  // expired. Nothing is resumed: no tool or model step runs, and a failed check never blocks the command.
  try {
    await expireWorkflowRunWaits(store);
  } catch {
    // The marks are a convenience for list and status; the next command tries again.
  }
  return store;
}

export async function withDurableRunStore<T>(
  storePath: string,
  body: (store: DurableRunStore) => Promise<T>
): Promise<T> {
  const store = await durableRunStoreFromPath(storePath);
  try {
    return await body(store);
  } finally {
    closeDurableRunStore(store);
  }
}

export async function withWorkflowRunStore<T>(
  storePath: string,
  body: (store: WorkflowRunStore) => Promise<T>
): Promise<T> {
  const store = await workflowRunStoreFromPath(storePath);
  try {
    return await body(store);
  } finally {
    closeWorkflowRunStore(store);
  }
}

export function closeDurableRunStore(store: DurableRunStore): void {
  if (store instanceof SqliteDurableRunStore) {
    store.close();
  }
}

export function closeWorkflowRunStore(store: WorkflowRunStore): void {
  if (store instanceof SqliteWorkflowRunStore) {
    store.close();
  }
}

/** Load approval candidates for one run via indexed metadata lookup when supported by a DB-backed store. */
export async function workflowApprovalRecordsForRun(
  store: WorkflowRunStore,
  id: string
): Promise<readonly WorkflowRunRecord[]> {
  if (typeof store.findByMetadata === "function" && !(store instanceof FileWorkflowRunStore) && !(store instanceof InMemoryWorkflowRunStore)) {
    const targetRecord = await store.get(id);
    if (targetRecord === undefined) return [];
    const waitingCps = targetRecord.run.checkpoints.filter((cp) => cp.phase === "waiting");
    const matches = await Promise.all(waitingCps.map((cp) => store.findByMetadata!("resumedFromCheckpointId", cp.id)));
    const seen = new Set<string>([targetRecord.id]);
    const extras: WorkflowRunRecord[] = [];
    for (const batch of matches) {
      for (const item of batch) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          extras.push(item);
        }
      }
    }
    return [targetRecord, ...extras];
  }
  return store.list();
}

/** Collect due waiting runs and their `expiresAt` strings via paged candidate queries without full `store.list()`. */
export async function collectDueWaitingRunExpiries(
  store: WorkflowRunStore,
  at: Date
): Promise<Map<string, string>> {
  const due = new Map<string, string>();
  if (typeof store.listWaitingExpiryCandidates === "function") {
    const atMs = at.getTime();
    const pageSize = 200;
    const seenIds = new Set<string>();
    for (let offset = 0; ; offset += pageSize) {
      const page = await store.listWaitingExpiryCandidates({ limit: pageSize, offset });
      if (page.length === 0) break;
      let newInPage = 0;
      for (const stub of page) {
        if (seenIds.has(stub.id)) continue;
        seenIds.add(stub.id);
        newInPage += 1;
        if (stub.expiresAt !== undefined) {
          const expiresMs = Date.parse(stub.expiresAt);
          if (!Number.isFinite(expiresMs) || expiresMs > atMs) continue;
        }
        const record = await store.get(stub.id);
        if (record !== undefined && workflowRunsPastExpiry([record], at).length > 0) {
          due.set(record.id, workflowRunExpiresAt(record) ?? "");
        }
      }
      if (page.length < pageSize || newInPage === 0) break;
    }
    return due;
  }
  for (const record of workflowRunsPastExpiry(await store.list("waiting"), at)) {
    due.set(record.id, workflowRunExpiresAt(record) ?? "");
  }
  return due;
}
