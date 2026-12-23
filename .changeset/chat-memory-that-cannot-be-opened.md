---
"@omega/cli": patch
---

Changed: when the project's memory cannot be opened, `omega chat` says so in one line on stderr that names the folder and the reason, for example because `.omega` or a file in it belongs to another user after one start with `sudo`, or because a file is where the folder should be. `omega run`, `omega serve` and the other commands that take `--memory-store` say it too. They go on without that memory, as before, and nothing in it is changed: no new key is made.

Upgrade: nothing to do.
