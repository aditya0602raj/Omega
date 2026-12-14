---
"@omega/core": major
"@omega/memory": minor
---

Breaking: Harden token-only model hard budgets (`ModelProviderHardBudgetCapability.estimateInputTokens`), and add SSRF protection (`allowPrivateNetwork` and `fetchImpl` options) to `httpCrawlFetch`.

Upgrade: Update custom `ModelProviderHardBudgetCapability.estimateInputTokens` implementations to match the updated token-only budget signature, and pass `allowPrivateNetwork: true` to `httpCrawlFetch` when intentionally crawling loopback or private-network endpoints.
