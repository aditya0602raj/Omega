---
"@omega/cli": patch
---

Added: `omega studio` CLI command alias dispatching cleanly to `omega dev` with a helpful notice and full `--help`/completion parity, plus five new keyless runnable cookbooks (`76-bar-mem-causal-credit`, `77-dreaming-rollback`, `78-subscription-oauth-setup`, `79-python-omega-client`, and `80-trajectdb-replay`).

Fixed: updated the published package READMEs (including `@omega/core` and `@omega/sdk`) to document live `@future-agi/omega-*` npm installation instead of stale unpublished notices, fixed broken `#verified-frontier-benchmarks` anchors in root `README.md` with a hygiene regression test, documented multi-provider keyring subcommands in `omega auth --help`, and reconciled `cookbook-recipes` counts across `scripts/docs/claims.json`, `examples/cookbook/README.md`, and `README.md`.
