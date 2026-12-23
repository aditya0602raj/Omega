---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `omega chat --max-output-tokens <n>` (or `OMEGA_MAX_OUTPUT_TOKENS`) now bounds every model call of the session. It was sent only for a prompt given as an argument, and there a value under 2,048 was raised to 2,048; piped line mode and the full-screen terminal ignored it. A value that is not a whole number from 1 up, such as `abc` or `-5`, was ignored; it now exits with code 2. In `@omega/core`, `PidBudgetController` no longer raises a `baseMaxOutputTokens` or `minMaxOutputTokens` under 2,048 to 2,048.

Upgrade: nothing to change unless you pass `PidBudgetController` a `baseMaxOutputTokens` under 2,048 and relied on it being raised. Set 2048 there to keep that.
