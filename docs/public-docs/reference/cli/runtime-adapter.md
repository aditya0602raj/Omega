# omega runtime-adapter
<!-- page: type=reference status=ready applies-to=cli -->

Save, admit, check, review, promote, and invoke external workflow runtime adapters.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega runtime-adapter save <manifest.json> [--store .omega/runtime-adapters.json] [--source builder] [--tag workflow] [--json]
omega runtime-adapter admit <workflow-provider-kit.json> [--store .omega/runtime-adapters.json] [--proof-store .omega/proof-receipts.json] [--release-evidence-out release.json] [--json]
omega runtime-adapter list [--store .omega/runtime-adapters.json] [--adapter-id id] [--kind workflow_runtime] [--protocol a2a] [--capability workflow_run] [--json]
omega runtime-adapter get <recordId|adapterId> [--store .omega/runtime-adapters.json] [--json]
omega runtime-adapter check <manifest.json|adapterId> [--required-capability rollback] [--required-protocol a2a] [--resolved-credential-ref credential:id] [--resolved-secret-ref secret:id] [--required-evidence-ref trace:smoke] [--resolved-evidence-ref trace:smoke] [--rollback-ref rollback:id] [--save] [--json]
omega runtime-adapter readiness-list [--store .omega/runtime-adapters.json] [--adapter-id id] [--status ready|review_required|blocked] [--ready true] [--json]
omega runtime-adapter readiness-get <recordId> [--store .omega/runtime-adapters.json] [--json]
omega runtime-adapter readiness-latest <adapterId> [--store .omega/runtime-adapters.json] [--json]
omega runtime-adapter review <adapterId> --status proposed|accepted|rejected|promoted|retired [--reason text] [--evidence-ref trace:id] [--readiness-ref record:id] [--rollback-ref rollback:id] [--json]
omega runtime-adapter promote|accept|reject|retire <adapterId> [--reason text] [--evidence-ref trace:id] [--json]
omega runtime-adapter lifecycle-list [--adapter-id id] [--status promoted|retired] [--json]
omega runtime-adapter lifecycle-get <recordId> [--json]
omega runtime-adapter lifecycle-latest <adapterId> [--json]
omega runtime-adapter invoke <adapterId> --objective "..." [--operation workflow_run] [--input text|--input-file input.txt] [--endpoint https://runtime.example/run] [--resolve-credentials] [--credential-env-prefix OMEGA_] [--credential-provider-url https://secrets.example/resolve] [--allow-unready] [--json]
omega runtime-adapter invocation-list [--store .omega/runtime-adapters.json] [--adapter-id id] [--invocation-id id] [--operation workflow_run] [--status succeeded] [--json]
omega runtime-adapter invocation-update <recordId|invocationId> --status running|succeeded|failed [--output text|--output-file output.txt] [--trace-ref trace:id] [--artifact-ref artifact:id] [--json]
omega runtime-adapter invocation-poll <recordId|invocationId> [--status-endpoint https://runtime.example/status/{invocationId}] [--method GET|POST] [--resolve-credentials] [--json]
omega runtime-adapter invocation-get <recordId|invocationId> [--store .omega/runtime-adapters.json] [--json]
omega runtime-adapter invocation-latest <adapterId> [--store .omega/runtime-adapters.json] [--json]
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
