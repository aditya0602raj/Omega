# omega first-run
<!-- page: type=reference status=ready applies-to=cli -->

Track and verify an agent project launch checklist from config through release.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega first-run status [--dir .] [--evidence .omega/first-run-evidence.json] [--json] [--require-complete]
omega first-run evidence [--dir .] [--secret OMEGA_MODEL_API_KEY] [--workflow-run trace_id] [--eval-result eval_id] [--simulation-result sim_id] [--release release_id] [--json]
omega first-run check [--dir .] [--json]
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
