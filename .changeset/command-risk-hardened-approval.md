---
"@omega/core": minor
"@omega/cli": patch
---

Security: Shell commands that look read-only but can run another program, write a file or change a program's environment now need explicit approval instead of running automatically. This covers `rg --pre`, `--pre-glob`, `--search-zip`, `--config-path` and `--hostname-bin`, `ack --pager`, `env -S`, variables such as `GIT_*`, `PAGER`, `LD_*`, `DYLD_*` and `RIPGREP_CONFIG_PATH` set through `env`, `export` or `declare`, `git -c` and `--config-env` hooks, pagers and external diff tools, `sort -o` and `--compress-program`, `jq` reads of `env` or `$ENV`, `ps e`, and the output files `sort`, `uniq`, `tree` and `xxd` write. Saved and prefix approval rules in the CLI no longer approve these commands on their own. `@omega/core` exports `readOnlyBinaryWriteTargets`, which lists the files such a command writes.
