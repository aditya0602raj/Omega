---
"@omega/cli": patch
---

Fixed: `omega chat` retries a session transcript write that meets a busy session store, and a turn whose transcript copy, or whose automatic memory write, still is not saved now says so on the turn (`sessionWarning` and `memoryWarning` in `--json`) instead of dropping it silently.
