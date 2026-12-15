# omega skill
<!-- page: type=reference status=ready applies-to=cli -->

List visible skills across packs, learning stores, and project definitions, or verify skill artifacts.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega skill list [--capability-pack-store .omega/skillpacks/installations.json] [--learning-skill-store .omega/learning-skills.json] [--capabilities omega.capabilities.json] [--json]
omega skill verify <artifact.json> [--no-require-signature] [--json]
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
