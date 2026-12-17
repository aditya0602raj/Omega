---
"@omega/cli": patch
---

Fixed: without `--provider-id`, `omega worker` now also registers its provider under `OMEGA_MODEL` (when `--model` is not passed) and the adapter's `requestModel`, so runs queued with `--backend <vendor> --model <id>` drain cleanly from environment-configured workers too (not for echo). Any remaining SDK missing-provider advice on local or `--server` worker results (text and `--json`) is rewritten to CLI flags.
