# omega agent-mailbox
<!-- page: type=reference status=ready applies-to=cli -->

Open, list, inspect, send, claim, acknowledge, and close durable delegation mailboxes between agents.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega agent-mailbox open --objective "..." [--participant main:agent:main --participant worker:agent:worker] [--worker agent:worker] [--max-pending 10] [--allowed-intent delegation ...] [--claim-lease-ms 300000] [--max-attempts 3] [--require-ack|--no-require-ack] [--policy-metadata-json '{...}'] [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox list [--store .omega/agent-mailboxes.json] [--status open] [--participant-id agent:worker] [--json]
omega agent-mailbox get <sessionId> [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox send <sessionId> --from agent:main --to agent:worker --intent delegation --content "..." [--thread-id work-1] [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox deliveries [--session-id id] [--to agent:worker] [--status queued] [--available] [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox delivery <deliveryId> [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox claim <sessionId> --to agent:worker [--claimer agent:worker] [--lease-ms 300000] [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox ack <deliveryId> --by agent:worker [--status handled|blocked|failed] [--summary "..."] [--evidence-ref ref] [--takeover-reason "..."] [--store .omega/agent-mailboxes.json] [--json]
omega agent-mailbox close <sessionId> [--status closed|archived|paused|open] [--store .omega/agent-mailboxes.json] [--json]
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
