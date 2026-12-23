---
"@omega/cli": patch
---

Fixed: `omega chat --trust-directory` with a value it cannot read (`trust`, `maybe`, or two different values) no longer runs in a folder you trusted earlier as if you had said `trusted`. The line on stderr names the right values as before, the session runs with reduced trust, and nothing is saved.
