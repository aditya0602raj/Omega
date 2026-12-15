# omega prototype
<!-- page: type=reference status=ready applies-to=cli -->

Check no-UI prototype readiness and generate artifact execution plans.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega prototype readiness [--sandbox-root .] [--code-worker-proof .omega/code-worker-proof.json] [--proof-release-evidence .omega/code-worker-proof-release-evidence.json] [--require-no-ui-prototype-ready] [--require-code-worker-patch-integration-ready] [--require-code-worker-patch-lifecycle-ready] [--bench-dashboard .omega/bench-dashboard.json] [--benchmark-top5-priority-plan .omega/bench-dashboard.top5-priority-plan.json] [--benchmark-top5-priority-run-next-receipt .omega/bench-dashboard.top5-priority-run-next.receipt.json] [--benchmark-env-file .env] [--benchmark-omega-cli packages/cli/dist/index.js] [--benchmark-score-ladder-run-chain-receipt .omega/bench-score-ladder-run-chain.receipt.json] [--benchmark-score-ladder-cycle-run-receipt .omega/bench-score-ladder-cycle-run.receipt.json] [--benchmark-score-loop-run-next-receipt .omega/bench-score-loop-run-next.receipt.json] [--benchmark-score-loop-run-chain-receipt .omega/bench-score-loop-run-chain.receipt.json] [--benchmark-score-loop-repair-chain-receipt .omega/bench-score-loop-repair-chain.receipt.json] [--benchmark-score-loop-repair-cycle-run-receipt .omega/bench-score-loop-repair-cycle-run.receipt.json] [--benchmark-score-loop-repair-cycle-compare-receipt .omega/bench-score-loop-repair-cycle-compare.receipt.json] [--benchmark-score-loop-cycle-run-receipt .omega/bench-score-loop-cycle-run.receipt.json] [--require-benchmark-ready] [--require-benchmark-leaderboard-ready] [--agent-orchestration-receipt .omega/agent-orchestration.receipt.json] [--require-agent-orchestration-ready] [--dispatch-run-eval .omega/dispatch-run.eval.json] [--require-dispatch-run-eval-ready] [--worker-pool-eval .omega/worker-pool.eval.json] [--require-worker-pool-eval-ready] [--worker-recovery-execution .omega/worker-recovery-execution.json] [--require-worker-recovery-execution-ready] [--require-realtime-speech --speech-provider audio-compatible --speech-base-url url --speech-api-key-env OMEGA_SPEECH_API_KEY] [--speech-provider-conformance .omega/speech-provider-conformance.json] [--require-speech-provider-conformance-ready] [--out .omega/no-ui-prototype-readiness.json] [--release-server http://127.0.0.1:8787] [--release-server-api-key-env OMEGA_RELEASE_API_KEY] [--check] [--json]
omega prototype artifact-plan [--readiness .omega/no-ui-prototype-readiness.json] [--out .omega/no-ui-artifact-plan-summary.json] [--commands-out .omega/no-ui-artifact-plan.commands.sh] [--next-command-out .omega/no-ui-next-command.sh] [--check] [--json]
```

## Common options

- `--help`, `-h`: print the full command help and exit `0`.
- `--json`: emit machine-readable JSON output where supported by the subcommand.

## Exit codes

- `0`: command succeeded.
- `1`: command ran and reported an operational failure or refusal.
- `2`: invalid arguments, unknown flag, or missing required configuration.

See [Exit codes](../exit-codes.md) for the complete CLI exit-code contract.

## Related

- [CLI command reference](index.md): browse all `omega` command families.
- [Full CLI reference](../cli.md): complete flag listing across the CLI.
