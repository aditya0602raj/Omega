---
"@omega/cli": patch
---

Fixed: `omega chat` through the Future AGI gateway, with no model named or saved, no longer asks for `openai/gpt-5-mini`, which OpenAI stopped serving on 2026-12-11. It now asks for `openai/gpt-4o-mini`. A model from `--model`, `OMEGA_MODEL` or your gateway sign-in is used as before.
