---
"@omega/cli": patch
---

Fixed: `omega workflow resume` now refuses a resume whose remaining steps need an agent the CLI has not loaded before it claims the run, so the run stays waiting and the error tells you to pass `--spec`. The `Answer it:` hint that `omega workflow get` and `omega workflow list` print for a wait step now uses `--value-json` when later steps read fields of the answer, and names the `--spec` files a missing agent needs. Cookbook 38 ships the `resolver.agent.json` spec its README resume command uses.
