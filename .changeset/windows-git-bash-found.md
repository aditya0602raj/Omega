---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Windows with Git for Windows installed, `omega doctor` and `/doctor` no longer say that `bash` is not on PATH and that chat cannot run command lines. They now look for `bash` the way chat does, which finds Git's. On a computer that also has WSL, commands run with Git's `bash` and no longer with WSL's, which does not see the programs of Windows.

Upgrade: nothing to change. To run commands with another `bash`, put its path in `OMEGA_SHELL`.
