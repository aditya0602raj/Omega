# omega learning
<!-- page: type=reference status=ready applies-to=cli -->

Capture feedback from evals or trace trends, materialize learning plans, and manage review workflows.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega learning feedback-from-eval <evalRunId> --spec omega.agent.json [--eval-store .omega/evals.json|.omega/evals.sqlite] [--store .omega/learning.json] [--include-passed-cases] [--limit 5] [--owner-id user] [--release-id release] [--tag tag] [--out .omega/learning/feedback.json] [--json]
omega learning feedback-from-trace <traceId> --spec omega.agent.json --trace-file .omega/traces/run.json [--related-trace-id trace] [--store .omega/learning.json] [--plan-artifacts] [--materialize] [--queue-reviews] [--json]
omega learning feedback-from-trace-trend --spec omega.agent.json --trace-file .omega/traces/run.json [--trace-id trace] [--min-occurrences 2] [--max-groups 12] [--plan-artifacts] [--materialize] [--queue-reviews] [--json]
omega learning artifact-plan <learningItemId> --spec omega.agent.json [--store .omega/learning.json] [--workflow-id workflow] [--release-id release] [--owner-id user] [--input "..."] [--include-optional-artifacts] [--out .omega/learning/artifact-plan.json] [--json]
omega learning materialize-plan <artifact-plan.json> [--eval-store .omega/evals.json|.omega/evals.sqlite] [--regression-store .omega/regression-packs.json] [--kind agent_eval_case] [--item-id item] [--owner-id user] [--release-id release] [--save-without-review] [--out .omega/learning/materialization.json] [--json]
omega learning queue-reviews <materialization.json> [--review-store .omega/learning-reviews.json] [--owner-id user] [--json]
omega learning review-list [--review-store .omega/learning-reviews.json] [--status pending] [--json]
omega learning review-approve <reviewId> [--review-store .omega/learning-reviews.json] [--reviewer-id user] [--notes "..."] [--json]
omega learning review-reject <reviewId> [--review-store .omega/learning-reviews.json] [--reviewer-id user] [--notes "..."] [--json]
omega learning review-apply <reviewId> [--review-store .omega/learning-reviews.json] [--runbook-store .omega/learning-runbooks.json] [--release-checklist-store .omega/learning-release-checklist.json] [--skill-store .omega/learning-skills.json] [--workflow-communication-policy-store .omega/workflow-communication-policies.json] [--memory-store .omega/memory.json] [--eval-store .omega/evals.json] [--regression-store .omega/regression-packs.json] [--require-skill-gates] [--applied-by user] [--json]
omega learning runbook-list [--runbook-store .omega/learning-runbooks.json] [--agent-id agent] [--json]
omega learning release-checklist-list [--release-checklist-store .omega/learning-release-checklist.json] [--release-id release] [--json]
omega learning skill-list [--skill-store .omega/learning-skills.json] [--agent-id agent] [--json]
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
