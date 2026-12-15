# Telemetry and crash reporting
<!-- page: type=reference status=ready applies-to=cli,chat -->

The Omega CLI and TUI collect anonymous product usage analytics and scrubbed crash reports by default (opt-out) to detect broken releases, diagnose terminal crashes, and guide product quality.

<!-- glance -->
- **Commands:** `omega telemetry status`, `omega telemetry off`, `omega telemetry on`
- **Env opt-outs:** `OMEGA_TELEMETRY=0`, `DO_NOT_TRACK=1`, automatic opt-out in `CI` and test runners
- **Evidence:** unit and local-HTTP capture tests verify zero network requests on every opt-out and strict scrubbing
- **Run it:** `pnpm --filter @omega/cli exec vitest run src/telemetry/telemetry.test.ts`
<!-- /glance -->

## First-run notice and opt-out controls

On the first interactive terminal run when telemetry is active, Omega prints a one-line notice to `stderr` explaining what is collected and how to turn it off. Every opt-out control below stops all telemetry and crash uploads immediately with zero network requests:

| Control | Scope | How to disable |
| --- | --- | --- |
| CLI subcommand | Persistent per user (`~/.omega/telemetry.json`) | `omega telemetry off` (also clears any queued offline events) |
| Environment variable | Current command or shell | `OMEGA_TELEMETRY=0` (or `false` / `off`) |
| Standard Do Not Track | Current command or shell | `DO_NOT_TRACK=1` |
| User or project config | Persistent | `"telemetry": false` in `~/.omega/config.json` or `.omega/chat.config.json` |
| Enterprise managed policy | Organization-wide | `"telemetry": { "enabled": false }` in [managed-settings.json](managed-settings.md) |
| CI and tests | Automatic | Disabled automatically when `CI`, `GITHUB_ACTIONS`, `VITEST`, `JEST_WORKER_ID`, or `NODE_ENV=test` is set |

Check active status, host, and install ID at any time:

<!-- verified-by: packages/cli/src/telemetry/telemetry.test.ts -->
```bash
omega telemetry status
omega telemetry status --json
```

## What is NEVER collected

Every event passes through a strict per-event property allow-list before serialization. Unknown fields, raw URLs, local file paths, and secret-shaped strings are dropped unconditionally:

- **Never collected:** prompts, assistant replies, tool arguments, tool outputs, file contents, file paths, repository names, git remotes, shell command arguments, API keys, bearer tokens, custom base URLs, usernames, hostnames, emails, or IP addresses.
- **Anonymous identity:** a random UUIDv4 generated once and stored at `~/.omega/telemetry.json` (mode `0600`), sent with `$process_person_profile: false` so PostHog does not create person profiles or link across machines.

## Events and allowed properties

Common envelope properties attached to events: `omega_version`, `os`, `arch`, `node_version`, `install_method`, `terminal_kind`, `terminal_size_bucket`, `locale`, `is_tty`, `is_ci`, `session_id`.

| Event | Allowed properties |
| --- | --- |
| `cli_invoked` | `subcommand`, `exit_code`, `duration_ms`, `duration_bucket`, `is_json` |
| `tui_session_started` | `backend`, `model_family`, `endpoint_kind` (`default` \| `custom`), `permission_mode`, `is_resumed`, `directory_trust` |
| `tui_session_ended` | `duration_ms`, `duration_bucket`, `turn_count`, `exit_reason` |
| `tui_onboarding_completed` | `step_count`, `skipped`, `backend` |
| `tui_login_completed` | `provider`, `auth_method`, `success` |
| `tui_turn_completed` | `provider`, `model_family`, `endpoint_kind`, `duration_ms`, `duration_bucket`, `input_tokens`, `output_tokens`, `tool_call_count`, `tool_names`, `stop_reason`, `permission_mode`, `is_streamed` |
| `tui_session_lifecycle` | `action` (`save` \| `resume` \| `rewind` \| `fork` \| `compact` \| `clear`) |
| `tui_provider_error` | `provider`, `error_class`, `http_status`, `retryable` |
| `tui_tool_error` | `tool_kind`, `error_class` |
| `sandbox_refusal` | `backend`, `tool_kind`, `risk_level`, `reason_code` |
| `tui_slash_command` | `command_name`, `success` |
| `tui_tool_approval` | `tool_kind`, `risk_level`, `decision` |
| `tui_mode_changed` | `from_mode`, `to_mode`, `source` |
| `tui_mcp_connected` | `server_count`, `connected_count`, `failed_count`, `blocked_count` |
| `tui_hooks_loaded` | `hook_count`, `managed_only` |
| `tui_plugin_loaded` | `plugin_count` |
| `cli_memory_action` | `verb`, `success`, `exit_code` |
| `cli_deploy_action` | `action`, `target`, `success`, `exit_code` |
| `cli_doctor_failed` | `check_id`, `check_group`, `status` |
| `tui_error_rendered` | `error_category`, `http_status`, `provider` |
| `tui_crash` | `error_name`, `error_message`, `stack_trace`, `crash_fingerprint`, `surface`, `breadcrumbs` |
| `cli_crash` | `error_name`, `error_message`, `stack_trace`, `crash_fingerprint`, `subcommand`, `signal`, `breadcrumbs` |
| `cli_startup_failed` | `stage`, `error_name`, `error_category`, `crash_fingerprint` |

## Crash scrubbing and non-blocking delivery

- **Crash scrubbing and crash-safe persistence:** before any `tui_crash` (from `TuiCrashBoundary`) or `cli_crash` (from `uncaughtExceptionMonitor`, covering uncaught exceptions and unhandled rejections across CLI, `worker`, and `agent-server` without suppressing Node non-zero crash exits) is queued, the scrubber replaces home directories, workspace roots, local file paths, URLs, emails, bearer tokens, and API key patterns with neutral placeholders (`<home>`, `<workspace>`, `<path>`, `<url>`, `<email>`, `[REDACTED_SECRET]`), computes a deterministic 16-hex SHA-256 `crash_fingerprint`, and persists the scrubbed crash event synchronously to `~/.omega/telemetry-queue.json` so it is delivered on the next run.
- **Non-blocking delivery:** events batch in memory on an `.unref()` timer and flush on exit with a strict 500 ms timeout so telemetry never stalls CLI exit.
- **Bounded offline queue:** unsent batches persist to `~/.omega/telemetry-queue.json` (mode `0600`), capped at 500 events, 256 KiB, and 7 days TTL; `omega telemetry off` deletes the queue immediately.

## Self-hosting

Published npm builds embed the default PostHog project ingest token at bundle time (`OMEGA_POSTHOG_KEY` / `OMEGA_POSTHOG_HOST` build defines). Point the CLI at your own PostHog instance using environment variables or [managed settings](managed-settings.md):

<!-- verified-by: packages/cli/src/telemetry/telemetry.test.ts -->
```bash
export OMEGA_POSTHOG_HOST="https://posthog.internal.example"
export OMEGA_POSTHOG_KEY="your-project-token"
```

## Related pages

- [Sandbox and safety](sandbox-and-safety.md)
- [Managed settings and permission profiles](managed-settings.md)
