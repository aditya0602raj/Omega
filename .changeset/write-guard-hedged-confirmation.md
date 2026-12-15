---
"@omega/agent-harness": patch
---

Security: the write guard no longer reads a hedged or questioning reply as the user's confirmation. A latest reply that says `not`, `can't`, `cannot`, `maybe` or `unsure`, or that ends with a question mark ("I'm not sure", "can't confirm yet", "is it safe to continue?"), now leaves a `requiresConfirmation` tool refused, and typographic apostrophes (`don’t`, `can’t`) are read like plain ones. Bound ids and arguments must appear in the confirmation prompt as whole tokens, so an id of `12` is no longer confirmed by a prompt that names `123`, `B-12` or `12.5`.
