---
"@omega/cli": minor
---

Added: the full-screen `omega chat` now titles the terminal window and tab, which used to read `node`. It opens as `omega · <project folder>` and becomes `omega · <task>` after your first message: its first few words, at most 40 characters, chosen without a model call. A `◐` in front shows a turn is running. The title follows `/title` (or `/rename`) and starts over on `/new` and `/clear`. On exit, including Ctrl-C, a signal or a crash, the terminal gets its previous title back. Nothing is written, notification titles included, when stdout is not a terminal, in CI, on `TERM=dumb`, or with `OMEGA_NO_TERMINAL_TITLE=1`. Escape sequences and control characters in your message never reach the title. Every `omega` command also names its process `omega`: `ps` shows `omega` as the command, and on Linux, where tmux and most tools read the process name, that name is `omega` too.
