---
"@omega/cli": patch
---

Changed: `omega chat` flags that take a value now count when they are written `--flag=value`. Chat accepted that form, but ignored it for most flags without a word. A script that already has such a flag can therefore act differently: `--model=x` picks the model, `--max-turns=5` stops a turn after five rounds, `--session=<id>` and `--continue=<title>` open that saved conversation, and `--max-retries=` can raise what a run costs.

Upgrade: 1.9.0 ignored `--backend=<name>` and `--model=<id>` and answered with the saved backend and model. Now the chat uses the ones named, or stops and says why that backend could not start and what to do. Remove the flag to get the saved ones back.

A value the flag cannot use, such as `--max-turns=abc` or the id or title of no saved session, is left out, and the run goes on as in 1.9; a line on stderr now says so. `--workspace=`, `--forged-tool-store=`, `--effort=`, `--reasoning-effort=` and `--max-output-tokens=` are left out too, whatever the value: they would open another folder, load tools, or ask the model for something it may refuse. Write them in two words, for example `--workspace <dir>`. The line for `--workspace=` names the folder the chat works in.

A switch takes no value, so `--preaction-deny=true` still does not turn it on; a line on stderr now says so. Write `--preaction-deny`.

Fixed: after `/resume` into another chat, the line that names the model a project's file picks for chat summaries is shown when that chat has not shown it yet.
