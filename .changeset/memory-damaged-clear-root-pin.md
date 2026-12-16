---
"@omega/memory": patch
---

Security: `clearDamagedSidecars` now checks the store directory against the pin the `FileMemoryStore` took when it was constructed. Before, it pinned the directory by path in the locked step that counts the damaged entries, so a directory exchanged into the store's place at that moment (a `RENAME_EXCHANGE` with another directory) was pinned instead, and the clear could remove that other directory's entries with damaged names. Such a clear is now refused, and nothing outside the store is removed.
