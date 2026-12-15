---
"@omega/agent-harness": minor
---

Changed: `omega agents run` (and `omega-agents run`) prompts for each write by default when stdin and stdout are a terminal, and keeps the deny default otherwise. After the run it prints how many actions the approval policy denied, `--json` adds a `denied` count, and a run that completes while the default deny policy refused at least one action exits `3` instead of `0`. `OMEGA_AGENTS_HELP` documents the new default and exit code.

Upgrade: a script that relies on exit code `0` from a run under the default deny policy can pass `--approval deny` explicitly; an explicit `--approval deny` still exits `0` when the run completes.
