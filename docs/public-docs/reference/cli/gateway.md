# omega gateway
<!-- page: type=reference status=ready applies-to=cli -->

Run Omega locally as a Telegram bot or manage hosted gateway connection approvals.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega gateway --platform telegram --allow <userId> [--allow <userId>…]
omega gateway <connect|approve|status|disconnect>   owner setup and pairing management
omega gateway connect <platform> --bot-token <token> [--webhook-secret <secret>] [--verify-token <t>] [--phone-number-id <id>]
omega gateway disconnect <platform>
omega gateway approve <CODE> [--account <id>]
omega gateway status
omega gateway list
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
