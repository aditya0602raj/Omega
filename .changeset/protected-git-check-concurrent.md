---
"@omega/core": patch
---

Changed: the check that a command left a protected path such as `.git` unchanged now reads its files concurrently instead of one at a time. It still hashes every file body it hashed before and gives the same result for the same files. In a clone with many refs, logs and a worktree, each check took about 50 ms and now takes about 13 ms, and it runs before and after every shell, search and file-listing command in `omega chat`. At most 16 MB of file contents are held at once; a larger file is read on its own, as before.

Upgrade: nothing to change. No export or option of `@omega/core` changes.
