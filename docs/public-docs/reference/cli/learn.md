# omega learn
<!-- page: type=reference status=ready applies-to=cli -->

Curate the weak-task dataset into a training cohort and print readiness.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega learn cohort --dataset <store.json> [--min-rows-per-capability N] [--min-total-rows N] [--json]
omega learn export --dataset <store.json> [--out train.jsonl] [--holdout-out holdout.jsonl]
omega learn gate --baseline <results.json> --candidate <results.json>
omega learn loop --dataset <store.json> --base-model <id> --candidate-model <id> --train-file <train.jsonl> [--outputs <answers.json>] [--dry-run] [--json]
omega learn loop retention --receipts <receipts.json> [--json]
omega learn loop imitate --peer-trace <trace.json> --task <task.json> [--json]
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
