# omega workers
<!-- page: type=reference status=ready applies-to=cli -->

Plan and apply recovery for stale delegated worker sessions.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega workers recovery-plan (--sessions .omega/delegated-work.json | --plan plan.json) [--mailbox-store .omega/agent-mailboxes.json] [--session-store .omega/worker-recovery-sessions.json] [--out plan.json] [--check] [--json]
omega workers recovery-plan --server http://127.0.0.1:8787 [--session-id mailbox-session] [--limit 100] [--out plan.json] [--check] [--json]
omega workers apply-recovery (--plan plan.json | --sessions .omega/delegated-work.json) --mailbox-store .omega/agent-mailboxes.json --session-store .omega/worker-recovery-sessions.json [--now 2026-06-02T01:00:00.000Z] [--out execution.json] [--save-record --record-store .omega/delegated-work.json] [--json]
omega workers apply-recovery --server http://127.0.0.1:8787 --plan plan.json [--out execution.json] [--save-record --record-id id] [--json]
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
