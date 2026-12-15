# omega worker-runtime
<!-- page: type=reference status=ready applies-to=cli -->

Create, run, evaluate, convert, and admit external worker-runtime contracts.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega worker-runtime manifest --command <worker-cli> [--arg value] [--out runtime.json] [--json]
omega worker-runtime run --contract runtime.json --task "..." [--sandbox-root .] [--out session.json] [--adapter-out adapter.json] [--check] [--json]
omega worker-runtime eval session.json [--minimum-score 0.9] [--out session.eval.json] [--check] [--json]
omega worker-runtime to-delegated-adapter --contract runtime.json [--out adapter.json] [--json]
omega worker-runtime admit --contract runtime.json --task "..." [--worker-control-answer "..."] [--require-control-answer] [--admission-store .omega/worker-runtime-admissions.json|--server http://127.0.0.1:8787] [--adapter-store .omega/delegated-worker-adapters.json] [--session-out session.json] [--eval-out eval.json] [--adapter-out adapter.json] [--out admission.json] [--check] [--json]
omega worker-runtime admission-save admission.json (--admission-store .omega/worker-runtime-admissions.json|--server http://127.0.0.1:8787) [--adapter-store .omega/delegated-worker-adapters.json] [--json]
omega worker-runtime admission-list (--admission-store .omega/worker-runtime-admissions.json|--server http://127.0.0.1:8787) [--ready] [--control-ready] [--role implementer] [--capability code_edit] [--json]
omega worker-runtime admission-get <record-id> (--admission-store .omega/worker-runtime-admissions.json|--server http://127.0.0.1:8787) [--json]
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
