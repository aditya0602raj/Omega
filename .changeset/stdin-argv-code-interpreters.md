---
"@omega/core": patch
---

Fixed: under a `commandAllowlist`, the sandbox's shell-line guard no longer refuses an interpreter that is fed stdin when its program is on argv (`node -e`, `python3 -c`) or in a script file, so a `CommandSubagentRunner` child such as `node -e <code>` receives its task on stdin again. The guard reads the same per-interpreter argv grammar as the piped-interpreter risk check. An interpreter that reads its program from stdin (`node`, `node -`, `python3 -I`), or one with no argv grammar of its own (`sqlite3 notes.db`, `deno repl`), is still refused.
