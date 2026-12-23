---
"@omega/cli": patch
---

Changed: in a folder you have not trusted, a chat, `omega serve`, `omega web` and `omega code-worker` use an encrypted project memory by themselves only with a key of your own: one Omega made for you, one you give in `OMEGA_MEMORY_FILE_KEY`, or one that was already there, outside git, before this release. A memory that came with the project or from another computer is left as it is until you trust the folder, and one line says so.

A memory you name, with `--memory-store`, `--store` or `--mind-dir`, is used as before, and so are the `omega memory` commands. They add one line on stderr when the memory came with the project. `omega memory mcp` and `omega memory proxy`, which hand the memory to a model, need `--store` for such a memory until you trust the folder. `omega memory` no longer prints control characters from a memory to the terminal.

Omega writes down in its home directory which memory keys it made (a hash of each, in `memory-keys`) and when this release first ran on an existing home (`first-start.json`). `omega serve` starts no background dreaming from a dream schedule that git tracks until the folder is trusted.

Upgrade: nothing to change for your own projects. If your team keeps a shared memory in the project folder, trust the folder once (`omega permissions trust-directory trusted`) and it is used as before. The same goes for a project you copied from another computer, and for one on another disk than Omega's home directory in which no `omega chat` ran before. A script or a CI job that names its memory file needs no change. `omega permissions trust-directory` asks at a terminal, so a job that let a chat find the project's memory by itself, on an Omega home that is new on each run, now names it: `omega chat --memory-store .omega/chat-memory.json`. `omega code-worker` has no such flag and takes the key in `OMEGA_MEMORY_FILE_KEY`.
