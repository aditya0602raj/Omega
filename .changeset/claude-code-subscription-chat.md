---
"@omega/cli": patch
"@omega/core": patch
---

Fixed: Claude Pro/Max subscriptions now run through the user's unmodified local Claude Code CLI via `omega chat --backend claude-code` (aliases `claude-sub`, `claude-subscription`, default `claude-opus-5-5`) and `omega code-worker chat --provider claude-code`. Omega never reads or stores Claude.ai OAuth tokens, removes direct Anthropic PKCE OAuth, and keeps all stored Anthropic OAuth tokens quarantined (`omega auth logout --claude-token` removes them). Direct OAuth sign-in remains supported for OpenAI (ChatGPT/Codex), GitHub Copilot, xAI, OpenCode, Hugging Face, Moonshot (Kimi), OpenRouter, and Google. Also includes OAuth loopback keep-alive socket teardown and the `claude-opus-5-5` Anthropic default.
