---
"@omega/core": minor
"@omega/memory": minor
"@omega/workflow-graph-provider": minor
"@omega/agent-harness": patch
"@omega/studio-protocol": patch
"@omega/workflow-local-provider": patch
"@omega/cli": patch
---

Fixed: harden runtime scalability, A2A change-feed wakeups and boot-time persisted push scope restore, Studio bridge breakpoint replay, and CLI/TUI approvals, memory bounds, help parity, and Docker Compose release tags.

Added: delta checkpoint appending (`WorkflowRunStore.appendCheckpoint`) across file, SQLite, and Postgres stores, paged workflow expiry queries (`listWaitingExpiryCandidates`, `findByMetadata`), workflow run claim lease heartbeats (`startWorkflowRunClaimHeartbeat`), automatic durable task journal pruning/compaction (`FileOmegaDurableTaskJournalStoreOptions`, `prune`), bounded workflow-graph provider run caching (`maxCachedRuns`), optional `MemoryStoreMutationOptions.recordId` for record-scoped memory consolidation rollback, and non-durable scratch society queue mode (`SocietyDispatchPlaneInput.durable`).

Upgrade: existing callers of `new FileOmegaDurableTaskJournalStore(filePath)` and `createMemoryRecord(input)` remain source-compatible without modification because the added options (`FileOmegaDurableTaskJournalStoreOptions`, `MemoryStoreMutationOptions.recordId`) are optional. Callers adopting durable task journal retention limits can pass `{ maxTerminalRecords, autoCompactDeadLines }` as the second argument to `FileOmegaDurableTaskJournalStore`, and callers performing record-scoped consolidation writes can supply `{ recordId }` on `MemoryStore.put`.
