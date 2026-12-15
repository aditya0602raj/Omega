# omega durable-task
<!-- page: type=reference status=ready applies-to=cli -->

Compute schedule plans and check due runs for durable agent tasks.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega durable-task schedule-plan --schedule-id nightly-memory --task-id memory-consolidation --cadence daily [--out plan.json] [--json]
omega durable-task due-run --spec omega.agent.json --schedule-id nightly-memory --task-id memory-consolidation --cadence daily [--run-store .omega/runs.json|.omega/runs.sqlite] [--json]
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
