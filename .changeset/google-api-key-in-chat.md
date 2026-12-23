---
"@omega/cli": patch
---

Added: `omega chat --backend google` works with a key in `GOOGLE_API_KEY`, the name Google's own Gemini guides use. Chat read `GEMINI_API_KEY` only and said that no key was found.

Upgrade: nothing to change. `GEMINI_API_KEY`, a key file and a Google key or sign-in you saved are used first. Other Google services use the name `GOOGLE_API_KEY` too, so when you have chosen no provider, a key for any other provider still comes first, and the chat asks before it uses this one.
