# omega os
<!-- page: type=reference status=ready applies-to=cli -->

Omega OS — operate a hosted harness-OS daemon.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega os status [--url <url>] [--api-key <key>] [--json]
omega os processes <list|inspect|events|pause|resume|stop|kill|retry> ...
omega os promotions <list|verify|inspect|rollback> ...
omega os connectors <list|show|tools|connect|test|disconnect|oauth|api-key> ...
omega os connectors oauth status <id> [--limit <n>]
omega os connectors oauth start <id> --agent <agent>
omega os connectors oauth remount <id> --agent <agent>
omega os connectors oauth disconnect <id> --agent <agent> --confirm
omega os connectors api-key status <id> [--agent <agent>] [--limit <n>]
omega os connectors api-key connect <id> --agent <agent> --credential-env <ENV>
omega os connectors api-key rotate <id> --agent <agent> --credential-env <ENV>
omega os connectors api-key remount <id> --agent <agent>
omega os connectors api-key disconnect <id> --agent <agent> --confirm
omega os channels <list|events|event|subscriptions|subscription|deliveries|schemas|replays|subscribe|rotate-secret|test|emit|redrive|disable> ...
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
