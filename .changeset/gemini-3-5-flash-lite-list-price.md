---
"@omega/core": patch
---

Fixed: `google:gemini-3.5-flash-lite` and `gemini:gemini-3.5-flash-lite` have a list price: $0.30 input, $0.03 cached input and $2.50 output per 1M tokens, the Gemini API's Standard paid rates read from Google's price page on 2026-12-18. Gemini 3.5 Flash-Lite is the default Google model of `omega chat`; with the price, `--max-budget-usd` accepts the route and `/cost` shows its turns in dollars.
