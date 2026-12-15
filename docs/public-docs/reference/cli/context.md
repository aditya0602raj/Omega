# omega context
<!-- page: type=reference status=ready applies-to=cli -->

Capture, list, inspect, diff, and manage runtime context records and context-repair policies.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega context capture --spec omega.agent.json --input "..." [--memory-store .omega/memory.json] [--store .omega/contexts.json] [--user-id user] [--org-id org] [--workspace-id ws] [--rendered] [--json]
omega context list [--store .omega/contexts.json] [--agent-id agent] [--run-id run] [--session-id session] [--workspace-id ws] [--source runtime] [--limit 10] [--json]
omega context get <contextRecordId> [--store .omega/contexts.json] [--json]
omega context diff --from <contextRecordId> --to <contextRecordId> [--store .omega/contexts.json] [--json]
omega context repair-compare --before <contextRecordId> --after <contextRecordId> [--max-estimated-tokens 500] [--max-omitted 0] [--require-same-session] [--json]
omega context repair-optimize --before <contextRecordId> --after <contextRecordId> [--min-score-to-promote 0.9] [--json]
omega context repair-rehearse --before <contextRecordId> --after <contextRecordId> [--reviewed-action <actionId>] [--rehearsal-evidence <ref>] [--json]
omega context repair-apply --before <contextRecordId> --after <contextRecordId> --reviewed-action <actionId> --completed-action <actionId> --rehearsal-evidence <ref> --actor <id> [--application-store .omega/context-repair-policies.json] [--dry-run] [--json]
omega context repair-policy-list [--application-store .omega/context-repair-policies.json] [--status applied] [--policy-id id] [--limit 10] [--json]
omega context repair-policy-get <applicationId> [--application-store .omega/context-repair-policies.json] [--json]
omega context repair-policy-promote <applicationId> [--store .omega/contexts.json] [--application-store .omega/context-repair-policies.json] [--policy-store .omega/context-repair-policy-records.json] [--status accepted|promoted] [--reviewer id] [--json]
omega context repair-policy-record-list [--policy-store .omega/context-repair-policy-records.json] [--status promoted] [--policy-id id] [--limit 10] [--json]
omega context repair-policy-record-get <policyRecordId> [--policy-store .omega/context-repair-policy-records.json] [--json]
omega context repair-policy-rollback-rehearse --current <policyRecordId> [--rollback <policyRecordId>] [--policy-store .omega/context-repair-policy-records.json] [--json]
omega context repair-policy-rollback --current <policyRecordId> [--rollback <policyRecordId>] [--execute --approved --approved-by id --approval-id id] [--policy-store .omega/context-repair-policy-records.json] [--json]
omega context repair-policy-retire <policyRecordId> --actor <id> [--reason "why"] [--policy-store .omega/context-repair-policy-records.json] [--json]
omega context repair-policy-cross-user-opt-in <policyRecordId> --actor <id> --actor-role org_admin --approved [--org-id org] [--approval-id id] [--reason "why"] [--revoke] [--policy-store .omega/context-repair-policy-records.json] [--json]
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
