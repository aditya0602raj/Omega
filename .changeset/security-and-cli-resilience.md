---
"@omega/core": minor
"@omega/memory": patch
"@omega/sandbox-hosted-provider": patch
"@omega/bench": patch
"@omega/cli": minor
---

<!-- api-compatible: @omega/core#DEFAULT_MODEL_FIRST_BYTE_TIMEOUT_MS - lowers the default first-byte timeout from 180s to 60s to recover faster from silent model endpoints; callers can still override via firstByteTimeoutMs or OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS -->

Security:
- `omega web` now delivers browser sessions via URL fragment (`/#s=<token>`) and authenticates API calls through the `x-omega-web-session` header held in page memory rather than host-scoped `127.0.0.1` cookies, preventing sibling localhost ports from receiving the session credential and refusing `Cookie`/`Bearer` replays of browser tokens.

Added:
- Typed `OmegaRunInProgressError` (`OMEGA_RUN_IN_PROGRESS`) and `isOmegaRunInProgressError` in `@omega/core` when concurrent duplicate deliveries collide on an actively running journaled `runId`.
- Hard USD spend cap (`--max-budget-usd <usd>`) for `omega chat` across lead turns, delegates, verifiers, and retries (stopping further billable calls with exit 3 and refusing unpriced routes with exit 2).
- Structured automation I/O flags `--input-format <text|jsonl>` and `--output-schema <file>` for `omega chat` with fail-closed validation.

Fixed:
- Lowered `DEFAULT_MODEL_FIRST_BYTE_TIMEOUT_MS` to 60s and applied first-byte timeout + single stall retry to non-streaming Chat Completions requests.
- Included network error `cause.code` and target host in `HostedSandboxError` messages from `@omega/sandbox-hosted-provider`.
- Upgraded the local Docker deployment front forwarder to route HTTP/1.1 requests per request and transparently hand off unticketed cutover `503` (`Retry-After: 0`) refusals to the new revision, eliminating 503 gaps during deploys, rollbacks, and scales; clarified in-place restart downtime in `omega deploy --help`.
- Detected dated plain-language memory updates (`As of <date>, ... changed to ...`) in conflict review, search ranking, and dreaming; deduplicated repeated convention auto-captures in chat.
- Checked Harbor adapter/verifier prerequisites before writing manifests in `omega bench official-plan` and updated Harbor help examples to valid import paths / checkout labels.
- Aligned Hub plugin starter template README and tagline with `--disabled` CLI defaults.
- Fixed provider readiness and setup guidance across gateway, Ollama/LM Studio, Vertex AI, and custom providers, and added OpenRouter `--live` key check tests.
- Held prompts entered before connecting a model in TUI chat without invoking Echo, offering to send the held task once after `/login` or model bind.
