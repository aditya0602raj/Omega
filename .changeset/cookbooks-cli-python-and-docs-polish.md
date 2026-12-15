---
"@omega/cli": patch
"@omega/core": patch
"@omega/agent-harness": patch
"@omega/sdk": patch
---

Fixed: polish CLI, cookbooks, Python client packaging, and documentation — exit non-zero on failed piped `omega chat --json` turns, include host sandbox warnings in `omega doctor`, streamline `omega setup` model selection and output, route TUI sleep-inhibitor notices to the status line, deduplicate `omega serve` relative A2A warnings, restrict `~/.omega/models-dev.json` to mode `0600`, guard `--env-file` in the CLI launcher, reuse up-to-date workspace builds in `install.sh`, slim Docker images with CI size budgets, ship `LICENSE` and `__all__` in `omega-client`, fix cookbook/tutorial recipes and docs site default refs, and tighten package READMEs and metadata.
