# omega plugins
<!-- page: type=reference status=ready applies-to=cli -->

A plugin contributes tools by declaring an MCP server. That server runs as a SEPARATE process

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega plugins add <dir> [--yes]   (install a third-party omega.plugin.json extension)
omega plugins list | inspect <id> | verify [<id>] | enable <id> | disable <id> | remove <id>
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
