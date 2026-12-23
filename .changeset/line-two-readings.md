---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a command line for an `sh` that may not be Bash is read in both ways, and where nobody can be asked it is refused when either reading stopped before the end of the line.

Upgrade: nothing to do. `@omega/core` has no changed exports.
