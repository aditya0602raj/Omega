# omega memory
<!-- page: type=reference status=ready applies-to=cli -->

List, search, store, erase, repair, and manage memories, memory blocks, links, and conflict policies.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega memory list [--store .omega/memory.json] [--scope workspace] [--user id] [--project id] [--workspace-id ws] [--org-id org] [--tenancy single-org|multi-tenant] [--provenance] [--json]
omega memory search --query "..." [--scope workspace] [--user id] [--project id] [--org-id org] [--kind semantic] [--limit 8] [--strategy auto|focused|entity|relational|temporal|aggregate|off] [--tenancy single-org|multi-tenant] [--include-quarantined] [--json]
omega memory delete <memoryId> [--verify|--erase] [--no-cascade] [--reason "..."] [--requested-by who] [--receipt-out receipt.json] [--tenancy single-org|multi-tenant] [--json]
omega memory erase [--user <id>] [--workspace-id <id>] [--sessions a,b] [--org-id <org>] [--store .omega/memory.json] [--receipt-dir .omega/erase-receipts] [--reason "..."] [--requested-by who] [--blocks] [--transcripts] [--session-store .omega/chat-sessions.json] [--dry-run] [--verbose] [--verify-receipts] [--json]
omega memory audit-global --tenancy multi-tenant [--store .omega/memory.json|memory.db] [--json]
omega memory repair-tenant-ids [--store .omega/memory.json|memory.db] [--set <memoryId>.<field>=<value>]... [--apply --actor <userId>] [--json]
omega memory key export [--store .omega/memory.json]
omega memory status [--store <path>] [--json]
omega memory quarantine clear --store <path> [--dry-run]
omega memory block create --label "core" --content "..." --scope user [--namespace personal] [--agent-id agent] [--limit <n>] [--truncate] [--read-only] [--json]
omega memory block list [--workspace-id ws] [--namespace personal] [--json]
omega memory block update <blockId> [--content "..."] [--label "core"] [--tag policy] [--limit <n>] [--truncate] [--json]
omega memory block attach <blockId> --agent-id agent [--json]
omega memory block detach <blockId> --agent-id agent [--json]
omega memory block delete <blockId> | --label <label> [--workspace-id ws | --scope s] [--store <path>] [--receipt-out receipt.json] [--json]
omega memory link create --source-id <memoryOrBlockId> --target-id <memoryOrBlockId> --kind updates [--json]
omega memory link list [--json]
omega memory link delete <linkId> [--json]
omega memory conflicts [--workspace-id ws] [--include-resolved] [--json]
omega memory conflict policy [--workspace-id ws] [--strict] [--reviewed-cluster <clusterId>] [--json]
omega memory conflict resolve <linkId> --action accept-target [--reason "..."] [--json]
omega memory operations [--kind snapshot.restore] [--limit 25] [--json]
omega memory project [--workspace-id ws] [--namespace personal] [--no-operations] [--json]
omega memory snapshot create [--label baseline] [--workspace-id ws] [--json]
```

## Subcommand families

- `omega memory consolidation`: plan, rehearse, apply, and roll back memory consolidation cycles (`plan`, `pressure`, `cycle`, `receipt`, `rollback`) and run `omega memory rest-cycle`.
- `omega memory lessons`: inspect and sweep learned chat lessons (`plan`, `sweep`, `stats`, `purge-expired`).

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
