// Optimistic cache of a steer's immediate route answer, keyed by run id until the next server read returns durable
// `steers` rows (AskSteerAction.tsx, AskSteerBox.tsx).

import type { StudioClient } from "@omega/studio-protocol/client";

type StudioRunSteerResult = Awaited<ReturnType<StudioClient["steer"]>>;

export interface OptimisticSteerReceipt {
  readonly result: StudioRunSteerResult;
  /** Number of durable server steers already known for this run when the optimistic receipt was recorded. */
  readonly afterCount: number;
}

const receipts = new Map<string, OptimisticSteerReceipt>();
const listeners = new Set<() => void>();

export function noteSteerReceipt(runId: string, result: StudioRunSteerResult, afterCount = 0): void {
  receipts.set(runId, { result, afterCount });
  for (const listener of listeners) listener();
}

export const steerReceipt = (runId: string): StudioRunSteerResult | undefined => receipts.get(runId)?.result;
export const steerReceiptEntry = (runId: string): OptimisticSteerReceipt | undefined => receipts.get(runId);

export function clearSteerReceipt(runId: string): void {
  if (!receipts.delete(runId)) return;
  for (const listener of listeners) listener();
}

export function subscribeSteerReceipts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
