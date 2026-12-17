---
"@omega/core": patch
---

Added: opt-in long-run bounding for providers with no declared context window. Setting `OMEGA_DEFAULT_CONTEXT_WINDOW_TOKENS` to a token count caps the request at 4 bytes per token and 128 messages, drops trimmed turns from the run transcript and compacts tool results older than the newest 64. Unset, a run keeps every message and tool result as before.
