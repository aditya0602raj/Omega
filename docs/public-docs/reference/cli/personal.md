# omega personal
<!-- page: type=reference status=ready applies-to=cli -->

Local personal hosting (start, supervise, and service) is part of the hosted Future AGI product.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega personal health [--state .omega/personal-process.json] [--id <processId>] [--stale-ms 30000] [--no-probe] [--service] [--require-service] [--fail-on-degraded] [--json]
omega personal recover [--state .omega/personal-process.json] [--service] [--install-service] [--activate-service] [--apply] [--json]
omega personal status [--state .omega/personal-process.json] [--id <processId>] [--json]
omega personal stop [--state .omega/personal-process.json] [--id <processId>] [--reason "why"] [--json]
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
