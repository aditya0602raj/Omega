---
"@omega/agent-harness": minor
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": patch
---

Changed: require an explicit sandbox choice (`sandboxKind: "container"` or `"local"`, `sandboxFor`, or `dedicatedTaskContainer: true`) in `createHarnessAgent`, `createHarness`, and `createWorkAgent`; add `PsqlBridgeOptions.maxConnections` and a built-in bounded PostgreSQL TCP connection pool for `PgVectorMemoryStore`; add `ModelRetryOptions.resendInternalServerErrorStatus` for bounded HTTP 500 gateway retries; honor `OPENAI_BASE_URL` on `openai:` routes and backoff with `Retry-After` on OTLP env defaults; align Future AGI content-capture docs with default-off; and harden CLI chat, hooks, MCP, doctor, deploy, worker, and TrajectDB reliability.

Upgrade: callers of `createHarnessAgent`, `createHarness`, and `createWorkAgent` that previously omitted sandbox options must pass an explicit `sandboxKind: "container"` (with optional `sandboxContainerImage`), `sandboxKind: "local"`, `sandboxFor`, or `sandbox` choice; Future AGI Observe users who want prompts and tool payloads captured should set `OMEGA_FI_CAPTURE_CONTENT=true`.
