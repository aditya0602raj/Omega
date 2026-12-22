export const MEMORY_DREAM_RUN_USAGE =
  'omega memory dream run [--store .omega/memory.json] [--dry-run] [--max-cost <usd>] [--max-tokens <n>] [--scope workspace] [--json]';
export const MEMORY_DREAM_SCHEDULE_USAGE =
  'omega memory dream schedule [--store .omega/memory.json] [--cron "0 3 * * *"] [--idle-after <duration>] [--max-cost <usd>] [--max-tokens <n>] [--enable|--disable] [--json]';
export const MEMORY_DREAM_STATUS_USAGE =
  'omega memory dream status [--store .omega/memory.json] [--json]';
export const MEMORY_DREAM_HISTORY_USAGE =
  'omega memory dream history [--store .omega/memory.json] [--limit 20] [--json]';
export const MEMORY_DREAM_ROLLBACK_USAGE =
  'omega memory dream rollback <dreamId> [--store .omega/memory.json] [--json]';
/** The state of a dream in a list. One that was stopped finished no phase; what it changed until then can be rolled back. */
export function dreamState(receipt: { readonly status: string; readonly phases: readonly unknown[] }): string {
  return receipt.status === "applied" && receipt.phases.length === 0 ? "interrupted" : receipt.status;
}
