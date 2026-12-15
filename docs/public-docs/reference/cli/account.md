# omega account
<!-- page: type=reference status=ready applies-to=cli -->

Sign in to an Omega deployment as a user and manage your active session.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega account login [--server URL] [--email you@example.com] [--code 123456]
omega account login --password [--email you@example.com]
omega account status
omega account whoami
omega account models
omega account run "..."
omega account watch <conversationId>
omega account usage
omega account logout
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
