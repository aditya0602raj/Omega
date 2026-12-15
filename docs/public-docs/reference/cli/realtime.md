# omega realtime
<!-- page: type=reference status=ready applies-to=cli -->

`omega realtime` is a client of the /realtime/sessions API of an Omega runtime server. No server in this open-source CLI serves that API: `omega serve` serves a

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega realtime [hosted Future AGI service] start --server http://127.0.0.1:8787 [--agent-id id|--agent omega.agent.json] [--transport realtime-room|browser-webrtc] [--json]
omega realtime media-frame-speech-input <sessionId> --server http://127.0.0.1:8787 --frames-file frames.json [--append-frames] [--base64] [--stream] [--json]
omega realtime stats <sessionId> --server http://127.0.0.1:8787 --latency-ms 42 --packet-loss 0.01 [--json]
omega realtime list --server http://127.0.0.1:8787 [--json]
omega realtime get <sessionId> --server http://127.0.0.1:8787 [--json]
omega realtime events <sessionId> --server http://127.0.0.1:8787 [--json]
omega realtime input <sessionId> --server http://127.0.0.1:8787 --text "hello" [--source transport] [--json]
omega realtime turn <sessionId> --server http://127.0.0.1:8787 [--metadata-json '{}'] [--json]
omega realtime signal <sessionId> --server http://127.0.0.1:8787 --kind audio_level --audio-level 0.8 [--json]
omega realtime interrupt <sessionId> --server http://127.0.0.1:8787 --reason "operator" [--json]
omega realtime replay <sessionId> --server http://127.0.0.1:8787 [--json]
omega realtime close <sessionId> --server http://127.0.0.1:8787 [--reason done] [--json]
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
