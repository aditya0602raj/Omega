---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Windows the contract verifier keeps its model out of the grader folder when a path given to its file tools, or a full path in a command, is written the Windows way: with `\` or `/`, in any letter case, with `..` in it, or as `\\?\C:\…` or `/c/…`. As on Linux and macOS, a relative path in a command (`cat tests/check.py`), or one the shell puts together from variables, wildcards or quoted parts, is not recognised. Nor is a network path to the same disk (`//localhost/c$/…`), `/cygdrive/c/…`, a space written as `\ ` in a command, or a file stream (`tests::$DATA`) given to a file tool.

Upgrade: nothing to change. `touchesGraderPath` in `@omega/core` answers as before on Linux and macOS.
