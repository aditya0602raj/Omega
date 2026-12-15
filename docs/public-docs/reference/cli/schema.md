# omega schema
<!-- page: type=reference status=ready applies-to=cli -->

With your OpenAPI document, sdk-codegen generates client code for your API in TypeScript, Python or Go; this is not an Omega SDK for Python.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega schema agent-spec [--out schemas/agent-spec.schema.json]
omega schema agent-interaction-protocol [--out schemas/agent-interaction-protocol.schema.json]
omega schema proof-receipt [--out schemas/proof-receipt.schema.json]
omega schema runtime-adapter [--out schemas/runtime-adapter.schema.json]
omega schema artifacts [--json]
omega schema migration-plan --kind agent_spec [--artifact file.json] [--source-version 2026-01-01] [--approved-gates gate-a,gate-b] [--check] [--json]
omega schema stamp --kind agent_spec --artifact file.json [--version 2026-05-25] [--out stamped.json]
omega schema bindings [--language typescript] [--out-dir sdks/generated] [--json]
omega schema sdk-codegen [--language typescript --language go] [--openapi openapi.json] [--out-dir sdks/generated] [--json]
omega schema sdk-conformance-report --generated-dir sdks/generated --results typescript.results.json --results go.results.json [--quickstart-results <file>] [--result <language:status:count:ref>] [--check] [--json]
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
