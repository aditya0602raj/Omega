---
"@omega/cli": patch
---

Fixed: `omega chat` no longer sends a reasoning effort the model does not accept: an Anthropic model family without `xhigh`, and OpenAI models that stop at `high`, now get their closest level instead.
