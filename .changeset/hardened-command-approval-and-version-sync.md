---
"@omega/core": minor
"@omega/cli": patch
---

Added: Export `readOnlyBinaryWriteTargets` from `@future-agi/omega-core` to track file-write targets for `sort`, `uniq`, `tree`, and two-positional `xxd` commands.

Security: Harden sandbox command-risk and chat approval-gate classification across ripgrep, git, environment wrappers and declarations, `jq`, `ps`, `sort`/`uniq`/`tree`/`xxd`, and package-runner option shapes (including `npm exe`, dash-led option values, and skipped remote-runner words).

Fixed: Align source workspace manifests, container defaults, telemetry fallback versions, and version-pinned docs/examples with the newest recorded `1.4.1` release, add `docs/public-docs/releases/1.4.1.md`, and add `scripts/version-policy/check-source-version.mjs` to `check:version-policy`.
