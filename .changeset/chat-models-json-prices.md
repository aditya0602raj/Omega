---
"@omega/cli": patch
---

Fixed: `omega chat` prices a turn with the price you set for the model in `models.json`. `/cost`, the turn footer, `--cost-budget-usd` and `--max-budget-usd` ignored it: a custom provider's model showed no price and `--max-budget-usd` refused to start, and a built-in provider's model kept its list price. The price set under the session's provider now comes before the vendor's list price. Turns billed by a plan or by the gateway are priced as before. Cached input is charged at the input price, because `models.json` holds one input and one output price.
