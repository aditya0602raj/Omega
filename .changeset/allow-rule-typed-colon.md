---
"@omega/cli": patch
---

Fixed: an allowlist rule such as `openai:*` in the admin's model policy no longer permits a model of another provider whose ID is typed with that name and a colon in front (`--backend openrouter --model openai:gpt-4o-mini`).
