# omega prompt
<!-- page: type=reference status=ready applies-to=cli -->

Create, version, list, render, diff, push, and pull prompt templates.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega prompt from-spec --spec omega.agent.json [--store .omega/prompts.json] [--prompt-id id] [--label <label>] [--author-id <id>] [--tag release] [--tags a,b] [--metadata <json>] [--json]
omega prompt version --name "Support triage" (--template "Classify {{ticket}}"|--template-file <path>) [--prompt-id id] [--role system|user|assistant] [--model <id>] [--label <label>] [--author-id <id>] [--previous-version-id <id>] [--tag release] [--tags a,b] [--variable ticket:string:required] [--metadata <json>] [--store .omega/prompts.json] [--json]
omega prompt list [--store .omega/prompts.json] [--prompt-id id] [--tag release] [--tags a,b] [--limit 10] [--full] [--json] [--server <url> --token-file <path> [--timeout 30]]
omega prompt get <versionId|latest> [--id <versionId>] [--prompt-id id] [--store .omega/prompts.json] [--json] [--server <url> --token-file <path> [--timeout 30]]
omega prompt render <versionId|latest> [--id <versionId>] --prompt-id id --var ticket="..." [--store .omega/prompts.json] [--json]
omega prompt diff --from <versionId> --to <versionId> [--prompt-id id] [--store .omega/prompts.json] [--json] [--server <url> --token-file <path> [--timeout 30]]
omega prompt push [--prompt-id id] [--tag release] [--store .omega/prompts.json] [--dry-run] [--json] [--timeout 30] --server <url> --token-file <path>
omega prompt pull <promptId> [--tag release | --version <versionId>] [--store .omega/prompts.json] [--json] [--timeout 30] [--server <url> --token-file <path>]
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
