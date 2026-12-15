# omega audit
<!-- page: type=reference status=ready applies-to=cli -->

Read and verify the durable authorization audit ledger without modifying recorded entries.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega audit logs list [--store .omega/audit-log.json] [--decision allow|deny] [--principal <id>] [--json]
omega audit logs get <entryId> [--store .omega/audit-log.json] [--json]
omega audit logs verify [--store .omega/audit-log.json] [--key-env <VAR>] [--json]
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
