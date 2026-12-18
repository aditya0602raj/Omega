---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: Chat Completions requests to Google Gemini and Vertex AI OpenAI-compatible endpoints no longer send `prompt_cache_key`, which those endpoints reject with HTTP 400; strict endpoints that refuse `prompt_cache_key` with HTTP 400 or 422 retry once without it.
