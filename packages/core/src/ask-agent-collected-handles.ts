import type { AskAgentHandleStore } from "./ask-agent-handle-store.js";

// Discovery of uncollected asks is process-local, even for a store shared across processes.
export const collectedByStore = new WeakMap<AskAgentHandleStore, Set<string>>();

/** Marks an ended result as collected and reports whether this was the first collection. */
export function noteCollected(store: AskAgentHandleStore, askId: string): boolean {
  let collected = collectedByStore.get(store);
  if (collected === undefined) { collected = new Set(); collectedByStore.set(store, collected); }
  if (collected.has(askId)) return false;
  collected.add(askId);
  return true;
}

const capacityCheckByStore = new WeakMap<AskAgentHandleStore, () => boolean>();

/** Registers an in-memory capacity predicate checked before dispatching a new handle ask. */
export function registerHandleCapacityCheck(store: AskAgentHandleStore, hasCapacity: () => boolean): void {
  capacityCheckByStore.set(store, hasCapacity);
}

/** Returns whether a store has capacity for a new handle ask (true when no cap is registered). */
export function hasHandleCapacity(store: AskAgentHandleStore): boolean {
  const check = capacityCheckByStore.get(store);
  return check === undefined ? true : check();
}
