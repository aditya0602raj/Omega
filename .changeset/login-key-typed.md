---
"@omega/cli": patch
---

Fixed: `omega login openai sk-...` and `omega login openai --api-key sk-...` use the key that was typed. Before, they ignored it and asked for a key, or failed without a terminal.
