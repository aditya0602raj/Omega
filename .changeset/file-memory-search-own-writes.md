---
"@omega/memory": patch
---

Fixed: `FileMemoryStore.search` no longer answers `[]` when the same store instance writes (a `put`, `update` or `delete`) while the search waits on its embedder. It keeps every ranked row whose record did not change and drops only the rows that write changed or deleted, as `InMemoryMemoryStore` already does. Before, agents sharing one file store got empty searches for records that existed, and an agent recalling from memory answered "not in memory". A write published by another instance on the same file still starts the search again, as before.
