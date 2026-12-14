---
"@omega/core": minor
"@omega/memory": minor
---

Changed: Harden token-only model hard budgets (`ModelProviderHardBudgetCapability.estimateInputTokens`), and add SSRF protection (`allowPrivateNetwork` and `fetchImpl` options) to `httpCrawlFetch`. This ships in a 1.x minor release by owner decision: Omega stays on 1.x.

Upgrade: Update custom `ModelProviderHardBudgetCapability.estimateInputTokens` implementations to match the updated token-only budget signature, and pass `allowPrivateNetwork: true` to `httpCrawlFetch` when intentionally crawling loopback or private-network endpoints.

<!-- api-compatible: @omega/core#ModelProviderHardBudgetCapability.estimateInputTokens - the only change is a new optional trailing parameter (options?: { readonly requiresUsdPricing?: boolean }); existing callers pass one argument and still compile, and existing implementations that take only the request still satisfy the interface -->
