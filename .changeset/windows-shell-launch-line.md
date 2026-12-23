---
"@omega/cli": patch
---

Fixed: on Windows, and on macOS without `sandbox-exec`, the first launch of `omega chat` now says that the shell tool runs without filesystem isolation, so a command can change files outside the workspace. Which commands ask does not change there: in a trusted folder a low-risk command runs without a question, and every other one asks.
