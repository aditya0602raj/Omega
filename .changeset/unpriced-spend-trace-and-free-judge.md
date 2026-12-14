---
"@omega/core": patch
---

Fixed: an unpriced paid model call under a token-only spend budget is no longer reported as $0. The `model.spend_budget.reserved` and `model.spend_budget.settled` trace events carry `unpriced: true` instead of a `reservedUsd`/`costUsd` of 0, and society run telemetry reports such a call's cost as `"unknown"`. A model judge on a provider declared `billing: "free"` is priced at $0 and no longer counted as unpriced, and suite summaries count only judges marked unpriced toward `unpricedCalls`.
