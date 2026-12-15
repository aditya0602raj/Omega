# omega framework
<!-- page: type=reference status=ready applies-to=cli -->

Validate a portable framework bundle manifest, fingerprints, specs, workflows, evals, and CLI optimization-plan references.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega framework check <omega.framework.json> [--json]
omega framework bundle --spec omega.agent.json [--workflow omega.workflow.json] [--out-dir .omega/framework/app] [--id <id>] [--name <name>] [--description <text>] [--version <semver>] [--case-id <id>] [--case-input <text>] [--expected-output-contains <text>] [--team-protocol <name>] [--json]
omega framework commands <omega.framework.json> [--json|--script]
omega framework status <omega.framework.json> [--json] [--require-complete] [--require-integrity]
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
