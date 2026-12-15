# omega capability-packs
<!-- page: type=reference status=ready applies-to=cli -->

Inspect, check, install, verify, journal, and roll back capability packs.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega capability-packs inspect <path> [--json]
omega capability-packs plan <path> [--source-version git:<sha>] [--expected-fingerprint <sha256>] [--doctor-report <file>] [--eval-report <file>] [--json]
omega capability-packs check <path> --doctor|--eval --out <file> [--source-version git:<sha>] [--doctor-command "..."|--eval-command "..."] [--json]
omega capability-packs doctor [<path>] [--json]
omega capability-packs eval [<path>] [--json]
omega capability-packs install <path> --source-version git:<sha> --expected-fingerprint <sha256> --permission-reviewed --memory-reviewed --run-doctor|--doctor-report <file> --run-eval|--eval-report <file> --rollback-ref <ref> [--apply]
omega capability-packs list [--store .omega/skillpacks/installations.json] [--json]
omega capability-packs verify <installId> [--store .omega/skillpacks/installations.json] [--workspace .] [--json]
omega capability-packs journal [--store .omega/skillpacks/installations.json] [--journal .omega/skillpacks/journal.jsonl] [--json]
omega capability-packs get <installId> [--store .omega/skillpacks/installations.json] [--json]
omega capability-packs rollback <installId> [--apply] [--workspace .] [--force] [--store .omega/skillpacks/installations.json] [--journal .omega/skillpacks/journal.jsonl] [--reason "..."] [--json]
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
