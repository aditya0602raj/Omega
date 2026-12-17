---
"@omega/core": patch
---

Fixed: keep cold-CLI `FileAgentMailboxStore` synchronization O(active + tail) under `<file>.lock` by syncing the base snapshot and existing WAL tail before lock acquisition, pruning terminal deliveries into `<file>.archive.jsonl` (backed by a persisted `archivedIdBloom` index and `sessionMaxSeq`) during WAL compaction, quarantining torn or corrupt WAL records to `<file>.wal.quarantine.jsonl` rather than dropping them silently, and adding bounded jittered retry on `acknowledgeDelivery` lock timeouts with idempotency for matching `by`/`status`.

Added: one-OS-process-per-command cold-CLI mailbox load coverage and CLI lock-timeout retry helpers across agent-mailbox acknowledgement call sites.

Downgrade note: active base snapshots (`<file>`) retain schema `version: 1` with live deliveries (`queued` / `claimed`) and session records, so downgrading remains readable without corrupting active work; however, already-compacted terminal deliveries live in `<file>.archive.jsonl` (and quarantined corrupted WAL entries in `<file>.wal.quarantine.jsonl`), which older builds do not consult, and older builds will compute new delivery sequence numbers only from unarchived deliveries if `<file>` has no live deliveries.
