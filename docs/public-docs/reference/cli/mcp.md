# omega mcp
<!-- page: type=reference status=ready applies-to=cli -->

Manage Model Context Protocol servers and credentials for terminal chat.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega mcp add <name> <command> [args…] [--env K=V] [--trusted] [--scope user|project]   (local/stdio MCP server)
omega mcp add <name> --url https://… [--auth-token-env ENV] [--header K=V] [--trusted]   (remote/http MCP server)
omega mcp list | get <name> | remove <name> | add-json <name> '{…}'
omega mcp enable <name> [--scope user|project]
omega mcp disable <name> [--scope user|project]
omega mcp test <name> [--scope user|project] [--json]
omega mcp login <name> [--paste] [--scope user|project] [--json]
omega mcp logout <name> [--scope user|project] [--json]
omega mcp serve --spec <file> [--tool-name <name>] [--backend <vendor> [--model <model>]] [--capabilities <file>] [--http [--port 8788] [--host 127.0.0.1] [--auth-token-env <VAR>]]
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
