# omega runtime-session
<!-- page: type=reference status=ready applies-to=cli -->

List, inspect, and evaluate hosted runtime sessions and orchestration receipts.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega runtime-session communication-eval <sessionId|recordId> --server http://127.0.0.1:8787 [--communication-profile-file profile.json] [--adapt] [--check] [--proof-out proof.json] [--workflow-eval-out workflow.eval.json] [--json]
omega runtime-session orchestration-plan <sessionId|recordId> --server http://127.0.0.1:8787 [--objective "..."] [--out plan.json] [--json]
omega runtime-session orchestration-receipt <sessionId|recordId> --server http://127.0.0.1:8787 [--plan-file plan.json] [--progress-file progress.json] [--check] [--json]
omega runtime-session list --server http://127.0.0.1:8787 [--full] [--session-id id] [--status status] [--json]
omega runtime-session get <sessionId|recordId> --server http://127.0.0.1:8787 [--json]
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
