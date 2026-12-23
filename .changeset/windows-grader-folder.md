---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Windows the contract verifier keeps its model out of the whole grader folder, whichever way the path is written: `\` or `/`, any letter case, or a full path.

Upgrade: nothing to change. `touchesGraderPath` in `@omega/core` answers as before on Linux and macOS.
