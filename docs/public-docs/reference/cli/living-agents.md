# omega living-agents
<!-- page: type=reference status=ready applies-to=cli -->

Deploy, record outcomes for, inspect, improve, and roll back living agents.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega living-agents list [--tenant <t>] [--json]
omega living-agents deploy --agent <id> --tenant <t> --spec <text> [--signal accept-callback|tool-success|test-command|explicit-reward] [--tools a,b]
omega living-agents record --agent <id> --tenant <t> --input <text> --outcome success|failure|unknown [--score <0..1>]
omega living-agents history --agent <id> --tenant <t> [--json]
omega living-agents rollback --agent <id> --tenant <t> [--to <version>] [--applied <file.json>] [--out <file.json>] [--json]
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
