---
"@omega/cli": patch
---

Fixed: a headless `omega chat` run with `--dangerously-allow-all-tools` no longer refuses a shell command that runs `rm` (`no_interactive_channel`). With nobody to ask, full access now approves it, so a build or test chain that ends by deleting a scratch file runs. This holds for `--json` too, in a script or with the prompt on the command line. Kernel confinement still keeps the delete inside the workspace and its temp directory. In an interactive session such a command still asks every time. It is still refused where a person is at the terminal and chat cannot ask them: in a background lane of a line-mode session, or in a `--json` session you type into.

Upgrade: to have the usual delete commands refused in a script, put this in `~/.omega/permission-profiles.json` and add `--permission-profile no-delete` to the command: `{"no-delete": {"mode": "full-access", "tools": {"deny": ["rm *", "* rm *", "*/rm *", "* rm", "*;rm *", "*&rm *", "*|rm *", "*(rm *", "*'rm *", "*\"rm*", "*\\rm *", "*find *-delete*"]}}}`. A rule matches the text of the command line. These rules cover the usual spellings of `rm` and `find -delete`, not every one: `R=rm; $R -rf build` gets past them. They also do not cover other ways to delete, such as `git clean`, `unlink` or a Python script.
