---
"@omega/cli": patch
---

Fixed: the full-screen chat no longer ends when `.omega/scheduled-tasks.json` cannot be read, for example because of its permissions. It says so once, with the reason and the path, and goes on. The scheduled tasks run again as soon as Omega can read the file, and Omega does not write to it before that.
