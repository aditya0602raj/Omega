---
"@omega/cli": patch
---

Fixed: when `--max-budget-usd` stops a session in the full-screen terminal, the failed message says so, with the amount spent and how to go on. It showed "Details withheld" and told you to pick another model, which does not lift the limit. The session's scheduled tasks now pause with one notice and keep their schedule; before, each one kept firing into the same failure. Line mode is unchanged.
