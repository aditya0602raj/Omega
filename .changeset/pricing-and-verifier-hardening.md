---
"@omega/core": minor
"@omega/cli": patch
---

Added: `unpricedCalls` on `OmegaSpend`, `unpriced` on `OmegaSpendBudgetSettlement`, `OmegaSpendReservation`, and `OmegaSpendAttemptSettlement`, and `billing` on `settleSpendBudgetCall` input so token-only budgets never misreport unpriced paid calls as $0; judge suite summaries report `unpricedCalls` and `partialPricing`; line-mode `/why` captures per-turn traces across eviction; default Docker verifier forwards `inspectCommand` for JS and Python snippets.
