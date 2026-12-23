---
"@omega/cli": minor
---

Changed: in the full-screen `omega chat`, when you ask for work and the answer says that steps are still open, the chat leaves the answer in place by default and shows one quiet hint to send `continue`. Set `autoContinue` to `true` to opt into one bounded automatic follow-up; questions and requests for a plan are left alone.

Upgrade: existing configurations that do not set `autoContinue` no longer spend a second model turn automatically. `OMEGA_TUI_AUTO_CONTINUE=on` remains an explicit opt-in, and `OMEGA_TUI_AUTO_CONTINUE=off` disables continuation.
