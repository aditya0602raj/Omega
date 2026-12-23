---
"@omega/cli": patch
---

Changed: a headless `omega chat` run with `--dangerously-allow-all-tools`, also with `--json`, now runs a shell command that deletes with `rm` or `find -delete`; 1.9.0 refused it (`no_interactive_channel`). With nobody to ask, full access approves it, so a build or test chain that ends by deleting a scratch file runs. Kernel confinement still keeps the delete inside the workspace and its temp directory. In a session at a terminal such a command still asks every time, and is still refused where chat cannot ask the person there: in a background lane of a line-mode session, or with `--json`.

Upgrade: to go on refusing such deletes in a script, put `{"no-delete": {"mode": "full-access", "tools": {"deny": ["*rm *", "*rm", "*-delete*"]}}}` in `~/.omega/permission-profiles.json` and add `--permission-profile no-delete` to the command. The rules compare the text of the command: they also refuse other text that matches, such as `docker run --rm` or `npm run farm`, and they miss `rm` written another way, such as `X=rm; $X file`, `r''m file`, or `rm` followed by a tab.
