# omega delegated-work
<!-- page: type=reference status=ready applies-to=cli -->

Run delegated worker commands, manage session leases and mailboxes, and evaluate patch artifacts.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega delegated-work save <artifact.json> [--store .omega/delegated-work.json] [--source cli] [--tag tag] [--json]
omega delegated-work lease-transition <leaseRecordId|leaseId> --status released|expired|conflict [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--reason "..."] [--json]
omega delegated-work lease-release <leaseRecordId|leaseId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--reason "..."] [--json]
omega delegated-work lease-expire <leaseRecordId|leaseId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--reason "..."] [--json]
omega delegated-work lease-conflict <leaseRecordId|leaseId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--reason "..."] [--json]
omega delegated-work run --command <cli> --task "..." [--arg value] [--inherit-env] [--pass-env NAME] [--store .omega/delegated-work.json] [--subagent-session-store .omega/subagent-sessions.json] [--plan-id id] [--work-item-id id] [--proof-ref ref] [--tag tag] [--json]
omega delegated-work patch-capture --workspace <dir> [--patch-base <ref>] [--no-diff] [--max-diff-bytes N] [--max-files N] [--patch-out file.json] [--no-store] [--store .omega/delegated-work.json] [--json]
omega delegated-work patch-compare <basePatchRecordId> <candidatePatchRecordId> [--store .omega/delegated-work.json] [--check] [--json]
omega delegated-work patch-policy-eval <patchRecordId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--max-files N] [--max-insertions N] [--protected-path pattern] [--check] [--json]
omega delegated-work patch-release-gate <patchRecordId> [--review-record-id id] [--merge-record-id id] [--rest-record-id id] [--store .omega/delegated-work.json] [--check] [--json]
omega delegated-work adapter-save <adapter-manifest.json> [--adapter-store .omega/delegated-worker-adapters.json] [--source cli] [--tag tag] [--allow-literal <place>] [--json]
omega delegated-work adapter-list [--adapter-store .omega/delegated-worker-adapters.json] [--role implementer] [--capability code_edit] [--json]
omega delegated-work adapter-get <adapterRecordId> [--adapter-store .omega/delegated-worker-adapters.json] [--json]
omega delegated-work adapter-run <adapter-manifest.json>|--adapter-id <id> --task "..." [--arg value] [--inherit-env] [--pass-env NAME] [--task-delivery stdin|args|none] [--adapter-store .omega/delegated-worker-adapters.json] [--store .omega/delegated-work.json] [--subagent-session-store .omega/subagent-sessions.json] [--json]
omega delegated-work code-worker-admit <adapter-manifest.json>|--adapter-id <id> (--task "..."|--task-file <path|->) [--inherit-env] [--pass-env NAME] [--allow-literal <place>] [--adapter-store .omega/delegated-worker-adapters.json] [--mailbox-store .omega/agent-mailboxes.json] [--store .omega/delegated-work.json] [--out kit.json] [--json]
omega delegated-work interactive-session-send <mailboxSessionId> --from agent:main --to agent:worker --kind progress|question|answer|result --content "..." [--mailbox-store .omega/agent-mailboxes.json|--server http://127.0.0.1:8787] [--json]
omega delegated-work interactive-session-save <mailboxSessionId> [--mailbox-store .omega/agent-mailboxes.json|--server http://127.0.0.1:8787] [--store .omega/delegated-work.json] [--record-id id] [--json]
omega delegated-work interactive-session-eval <interactiveSessionRecordId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--eval-record-id id] [--check] [--json]
omega delegated-work interactive-session-optimize [--eval-record-id id] [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--profile-id id] [--profile-record-id id] [--plan-id id --session-id id --limit N] [--check] [--json]
omega delegated-work responder-policy-optimization-memory <profileRecordId> [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--memory-store .omega/memory.json] [--scope agent] [--agent-id id] [--json]
omega delegated-work runtime-mesh-plan --objective "..." --lane agent:impl=implementer --lane agent:reviewer=reviewer [--worker-runtime-admission-auto --worker-runtime-admission-store .omega/worker-runtime-admissions.json] [--store .omega/delegated-work.json|--server http://127.0.0.1:8787] [--json]
omega delegated-work runtime-mesh-open <meshRecordId> [--store .omega/delegated-work.json] [--mailbox-store .omega/agent-mailboxes.json|--server http://127.0.0.1:8787] [--json]
omega delegated-work dispatch-plan mission.dispatch.json [--team-optimization-profile id|--team-optimization-memory latest|--worker-adapter agent:worker=adapterRecordId|--worker-runtime-admission agent:worker=admissionRecordId|--worker-runtime-admission-auto] [--include-quarantined] [--worker-runtime-admission-store .omega/worker-runtime-admissions.json] [--memory-store .omega/memory.json] [--mailbox-store .omega/agent-mailboxes.json|--server http://127.0.0.1:8787] [--store .omega/delegated-work.json] [--session-id mission-session] [--record-id dispatch-record] [--allow-worktree-scope-conflicts] [--json]
omega delegated-work dispatch-run mission.dispatch.json --native-code-worker|--command <cli>|--adapter-id <id>|--worker-adapter agent:worker=adapterRecordId|--worker-runtime-admission-auto [--inherit-env] [--pass-env NAME] [--team-optimization-memory latest|--team-optimization-profile id] [--include-quarantined] [--parallel|--concurrency N] [--mailbox-store .omega/agent-mailboxes.json] [--store .omega/delegated-work.json] [--subagent-session-store .omega/subagent-sessions.json] [--json]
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
