---
"@omega/core": minor
---

Added: `@omega/core` exports `societyFiles(rootDir, societyId)` and its `SocietyFiles` return type (`ledgerPath`, `snapshotPath`), so code outside the package, such as the governed-crew cookbook recipe, can find a file-backed society's ledger and snapshot without importing a `dist/` path.
