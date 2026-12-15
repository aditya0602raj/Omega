# omega release
<!-- page: type=reference status=ready applies-to=cli -->

Create, list, inspect, compare, monitor, promote, and roll back agent releases.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega release create --spec omega.agent.json [--release-server http://127.0.0.1:8787] [--policy development|release|enterprise] [--environment production] [--capture-prompt] [--app-proof-evidence proof.json] [--workflow-room-proof-link room-proof.json] [--workflow-room-proof-repair-execution repair.json] [--require-workflow-room-proof-repair-execution] [--ship-cockpit-route-dispatch ship.dispatch.json] [--require-ship-cockpit-route-dispatch] [--launch-evidence-command-center-proof-receipt evidence-command.receipt.json] [--require-launch-evidence-command-center-ready] [--live-proof-suite live-smoke.suite.json] [--model-provider-smoke model.provider.proof.json] [--require-model-provider-smoke-ready] [--require-model-provider-smoke-challenge] [--model-provider-smoke-max-age-ms 3600000] [--realtime-provider-conformance realtime.provider.json] [--require-realtime-provider-ready] [--robotics-provider-conformance robotics.provider.json] [--require-robotics-provider-ready] [--workflow-runtime-provider-conformance workflow.provider.json] [--require-workflow-runtime-provider-ready] [--agent-orchestration-receipt orchestration.receipt.json] [--require-agent-orchestration-receipt-ready] [--subagent-replay-comparison subagent-replay.comparison.json] [--require-subagent-replay-comparison-no-regression] [--prototype-readiness no-ui-prototype-readiness.json --require-prototype-ready|--require-no-ui-prototype-ready] [--delegated-work-release-evidence proof.release-evidence.json|--delegated-work-artifact receipt.json|--delegated-work-record record.json|--delegated-work-record-id id (--delegated-work-store .omega/delegated-work.json|--delegated-work-server http://127.0.0.1:8787)] [--require-delegated-work-ready] [--shared-memory-lease-learning-proof lease-learning.proof.json] [--require-shared-memory-lease-learning-applied] [--require-app-proof-promotion-delta] [--require-app-proof-promotion-no-regression] [--sdk-conformance-report sdk.report.json] [--require-sdk-conformance] [--framework-check-result framework.check.json] [--deployment-target deployment.json] [--deployment-endpoint https://agent.example/run] [--runtime-adapter adapterId --runtime-adapter-store .omega/runtime-adapters.json] [--eval-result eval.json] [--require-benchmark-evidence] [--require-benchmark-gate-pass] [--simulation-result simulation.json] [--workflow-eval-result workflow.eval.json] [--runtime-session-communication-eval runtime-session.communication.json] [--release-artifact artifact.json] [--optimization-result agent.opt.json] [--workflow-optimization-result workflow.opt.json] [--model-route-policy model-route.policy.json|--model-route-policy-id latest] [--require-model-route-policy] [--workflow-communication-adaptation communication.adapt.json] [--workflow-communication-profile communication.profile.json] [--workflow-communication-policy communication.policy.json|--auto-workflow-communication-policy] [--workflow-communication-policy-store .omega/workflow-communication-policies.json] [--a2a-trust-dispatch trust.dispatch.json] [--a2a-trust-recovery trust.recovery.json] [--a2a-trust-recovery-rehearsal trust.rehearsal.json] [--a2a-trust-repair-policy trust.policy.json] [--a2a-trust-repair-policy-rollback trust.policy.rollback.json] [--require-a2a-trust-ready] [--require-a2a-trust-recovery-rehearsal] [--require-a2a-trust-recovery-freshness] [--require-a2a-trust-recovery-no-drift] [--json]
omega release list [--store .omega/releases.json] [--agent-id agent] [--environment production] [--status ready] [--json]
omega release get <releaseId> [--store .omega/releases.json] [--json]
omega release report <releaseId> [--store .omega/releases.json] [--ship-cockpit-target-closure-latency-ms 300] [--learning-owner-id ops] [--include-optional-learning-artifacts] [--materialize-learning] [--queue-learning-reviews] [--out release.scorecard.json] [--json]
omega release online-evals <releaseId> [--store .omega/releases.json] [--run-store .omega/runs.json|.omega/runs.sqlite] [--min-observations 1] [--min-pass-rate 0.95] [--min-average-score 0.8] [--max-observation-age-ms 3600000] [--tag release-smoke] [--required-tag release-smoke] [--json]
omega release online-eval-worker [--schedule-id production-online-eval] [--interval-ms 300000] [--worker-run-store .omega/release-online-eval-worker-runs.json] [--store .omega/releases.json] [--run-store .omega/runs.json|.omega/runs.sqlite] [--agent-id agent] [--environment production] [--status ready] [--auto-promote|--gate-promotion] [--promoted-by worker] [--json]
omega release online-eval-worker-runs [--worker-run-store .omega/release-online-eval-worker-runs.json] [--schedule-id production-online-eval] [--status promoted|promotion_blocked|attention_required] [--limit 25] [--json]
omega release compare <baselineReleaseId> <candidateReleaseId> [--store .omega/releases.json] [--out release.compare.json] [--json]
omega release history [--store .omega/releases.json] [--agent-id agent] [--environment production] [--limit 25] [--out release.history.json] [--json]
omega release alerts [--store .omega/releases.json] [--agent-id agent] [--environment production] [--sink console|webhook:https://ops.example] [--alert-kind workflow_room_proof_link_regression] [--min-severity warning|critical] [--cadence hourly] [--dispatch] [--execute] [--dispatch-store .omega/release-alert-dispatches.json] [--out release.alerts.json] [--json]
omega release alert-dispatches [--dispatch-store .omega/release-alert-dispatches.json] [--plan-id plan] [--status delivered|failed|skipped|dry_run] [--json]
omega release a2a-trust-remediation <releaseId> [--recovered-a2a-trust-dispatch trust.dispatch.json] [--execute --approved --approval-id id --approved-by user] [--owner-id user --team-id team --priority urgent] [--record --recovery-store .omega/release-a2a-trust-recoveries.json] [--out trust.recovery.json] [--json]
omega release a2a-trust-recoveries [--recovery-store .omega/release-a2a-trust-recoveries.json] [--release-id release] [--status ready|blocked|pending_approval|rolled_back] [--owner-id user] [--limit 25] [--json]
omega release a2a-trust-recovery-rehearse <recoveryId> [--recovery-store .omega/release-a2a-trust-recoveries.json] [--recovered-a2a-trust-dispatch trust.dispatch.json] [--allow-unapproved] [--allow-missing-evidence] [--out trust.rehearsal.json] [--json]
omega release a2a-trust-recovery-rollback-rehearse <recoveryId> --recovery-rehearsal trust.rehearsal.json [--action-id id] [--allow-missing-rehearsal] [--out trust.rollback-rehearsal.json] [--json]
omega release a2a-trust-recovery-rollback <recoveryId> --recovery-rehearsal trust.rehearsal.json [--execute --approved --approval-id id --approved-by user] [--action-id id] [--out trust.rollback.json] [--json]
omega release a2a-trust-repair-policy-plan [--agent-id agent] [--environment production] [--base-policy release] [--min-rollbacks 2] [--out trust.policy-plan.json] [--json]
omega release a2a-trust-repair-policy-apply --plan trust.policy-plan.json [--execute --approved --approval-id id --approved-by user] [--check] [--out trust.policy.json] [--json]
omega release a2a-trust-repair-policy-rollback --application trust.policy.json [--execute --approved --approval-id id --approved-by user] [--check] [--out trust.policy.rollback.json] [--json]
omega release promote <releaseId> [--environment production] [--promoted-by user] [--reason "..."] [--json]
omega release rollback <releaseId> [--rolled-back-by user] [--reason "..."] [--json]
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
