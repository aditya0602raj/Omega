---
"@omega/cli": minor
---

Changed: in line mode and with `--json`, `omega chat` no longer sends a request again once text of its answer was printed. A connection that dropped, ended early or went silent part-way through an answer was sent again up to `--max-retries` times on most providers, so the output held the half answer and then the whole one, and both were charged. The turn now fails, the text that arrived is saved in the session, and a one-shot run exits 1. A failure before any text is still sent again, and the full-screen chat still replaces the half answer.

Upgrade: a script that relied on that second answer should check the exit code, or the error in the `--json` record, and run the command again itself.
