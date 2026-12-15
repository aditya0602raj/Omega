# omega model
<!-- page: type=reference status=ready applies-to=cli -->

List model catalogs, run live smoke or conformance checks, and manage model route policies.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega model list|catalog [--provider <id>] [--grep <text>] [--json]
omega model smoke [echo|chat-completions-compatible|responses-compatible] [--env-file path] [--base-url url] [--model model] [--api-key-env OMEGA_MODEL_API_KEY] [--no-challenge] [--out proof.json] [--json]
omega model smoke-suite [--config live-smoke.json|chat-completions-compatible] [--env-file path] [--base-url url] [--model model] [--api-key-env OMEGA_MODEL_API_KEY] [--out live-smoke.receipt.json] [--suite-out live-smoke.suite.json] [--proof-store .omega/proof-receipts.json|--save-proof] [--require-live] [--json]
omega model conformance [echo|chat-completions-compatible|responses-compatible] [--env-file path] [--base-url url] [--model model] [--api-key-env OMEGA_MODEL_API_KEY] [--required-modality text] [--require-live] [--out kit.json] [--report-out report.json] [--release-evidence-out release.json] [--proof-out proof.json] [--proof-store .omega/proof-receipts.json] [--allow-warning-receipt] [--json]
omega model kit <kit-module> [--export default] [--env-file path] [--out kit.json] [--report-out report.json] [--release-evidence-out release.json] [--proof-out proof.json] [--summary-out summary.json] [--proof-store .omega/proof-receipts.json] [--allow-warning-receipt] [--json]
omega model route-optimize --trace-file .omega/traces.json [--trace-id trace] [--router-id model-router] [--min-calls 3] [--max-fallback-rate 0.2] [--learned-policy-id policy-id] [--out .omega/model-route-policy.json] [--json]
omega model route-policy apply --recommendation .omega/model-route-policy.json [--status accepted] [--store .omega/model-route-policies.json] [--json]
omega model route-policy list [--store .omega/model-route-policies.json] [--status candidate|accepted|promoted|retired] [--json]
omega model route-policy get <policyRecordId> [--store .omega/model-route-policies.json] [--json]
omega model route-policy promote <policyRecordId> [--reviewer id] [--json]
omega model route-policy retire <policyRecordId> [--reviewer id] [--json]
omega model route-policy rollback-rehearse <policyRecordId> [--rollback-policy-id id] [--out rollback.rehearsal.json] [--json]
omega model route-policy rollback <policyRecordId> --rehearsal rollback.rehearsal.json [--execute --approved --approval-id id --approved-by user] [--json]
omega model route-policy compare-production <policyRecordId> --trace-file .omega/production-traces.json [--min-observed-calls 10] [--max-fallback-rate 0.2] [--out route-policy.compare.json] [--json]
omega model route-policy drift-worker [policyRecordId] --trace-file .omega/production-traces.json [--worker-run-store .omega/model-route-drift-worker-runs.json] [--dispatch-alerts] [--json]
omega model route-policy drift-worker-runs [--worker-run-store .omega/model-route-drift-worker-runs.json] [--json]
```

## Vendor diagnostics

Run `omega doctor` to inspect configured model vendors and verify credential readiness.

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
