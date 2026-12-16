---
"@omega/core": patch
---

Fixed: speed up `FileAgentMailboxStore` and `withFileStoreLock` under high agent concurrency by appending mutations past 32 deliveries to an epoch-tracked write-ahead log (`<file>.wal.jsonl`), indexing active deliveries and session sequences, using tight jittered lock backoff, and skipping redundant lock staging directories while another owner holds the lock.
