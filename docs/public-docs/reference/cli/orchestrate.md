# omega orchestrate
<!-- page: type=reference status=ready applies-to=cli -->

Run a gated orchestration-scheduler cycle against a plan input and inspect receipts.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega orchestrate run --plan <plan-input.json> [--trace <trace.json>] [--check] [--now <iso>] [--json]
omega orchestrate run --plan-json '<inline-json>' [--trace-json '<inline-json>'] [--check] [--now <iso>] [--json]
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
