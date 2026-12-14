---
"@omega/cli": patch
"@omega/core": patch
"@omega/memory": patch
---

Fixed: society, memory and worker recovery at scale. A durable `memory_write` step now keeps a record-scoped rollback bundle (the one record it replaced, if any) instead of a whole-store snapshot, and its undo restores that record or deletes the step's own record, refusing a record of another organization. A durable society snapshot keeps every assignment and commitment and loads its full ledger back from the NDJSON log. Quorum voters are deduplicated, worker recovery redelivers once, the Docker verifier delegates `inspectCommand`, and an in-memory memory search keeps rows that are still live after a concurrent write.
