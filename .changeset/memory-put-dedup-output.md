---
"@omega/cli": patch
---

Fixed: `omega memory put` now prints `already stored` (and sets `"deduplicated": true` in `--json` output) when deduplication returns an existing record instead of printing `stored`.
