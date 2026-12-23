---
"@omega/cli": patch
---

Changed: `/review --uncommitted`, `/code-review --uncommitted` and `/security-review --uncommitted` now also send new files that git does not track yet to the model, without the protected ones such as `.env`, `.ssh` and `secrets`; name a file in `.gitignore` to leave it out. The review and the full-screen `/diff` take at most 200 new files and 8 MB of them, and a line says how many were left out and why. A file you `git add` first is not counted.

Upgrade: nothing to do, unless the folder holds new files the model should not see: name those in `.gitignore` first.
