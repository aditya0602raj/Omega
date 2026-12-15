# omega proof
<!-- page: type=reference status=ready applies-to=cli -->

Proof receipts are portable evidence envelopes for visual, command, release, and governance gates. Supported protocols include omega-builder-visual-proof/v0 and

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega proof validate .omega/proofs/builder-command-brief/proof-receipt.json [--require-passed] [--json]
omega proof save .omega/proofs/builder-command-brief/proof-receipt.json [--source builder] [--tag command-brief] [--json]
omega proof list [--source builder] [--tag command-brief] [--json]
omega proof get <recordId> [--store .omega/proof-receipts.json|.omega/proof-receipts.sqlite] [--json]
omega proof summary <receipt.json> [--json] [--require-passed|--check]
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
