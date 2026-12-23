---
"@omega/cli": patch
---

Fixed: `omega chat` no longer runs `git` when it starts on a machine that has no checkouts of background tasks. The cleanup of old checkouts asked `git` where the repository is before it looked whether there was anything to clean up.
