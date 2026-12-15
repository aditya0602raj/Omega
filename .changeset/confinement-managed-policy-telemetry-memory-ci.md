---
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": minor
---

Added: Linux Landlock kernel shell write confinement (`linux-landlock`; network `none`/`egress` still need a network namespace and are refused without one) in `@omega/core`, enterprise managed settings (`managed-settings.json`) and reusable named permission profiles (`--permission-profile`, `/permission-profile`) in `@omega/cli`, anonymous PostHog product analytics and scrubbed crash reporting, on by default (`omega telemetry status|on|off`), in `@omega/cli`, and dry-run write-plan parity (`plannedWrites`) in `@omega/memory` and `/evolve` / `omega evolve`.

Fixed: causal attribution scoring for RRF-fused memory traces (`additiveScore` instead of raw RRF rank score), cross-session `/dream` contradiction quarantine preserving unrelated facts, strict unknown-flag validation and bitemporal `--as-of` filtering across all `omega memory` verbs, and remaining prototype-read hygiene and docs-example regressions.

Upgrade: `@omega/core` adds `"linux-landlock"` to `SandboxShellConfinementMechanism` and `SandboxNetworkMechanism`; `@omega/memory` adds `LivingReconciliationPlannedWrite` and optional `plannedWrites` on `LivingReconciliationResult`. The CLI/TUI now sends anonymous usage and scrubbed crash telemetry by default, never in CI/tests. It never asks: the first run prints a one-time notice that says how to turn it off. Studio, the agent server, the SDKs and the VS Code extension follow the same defaults and off controls. Turn it off any time via `omega telemetry off`, `OMEGA_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `"telemetry": false` in config.
