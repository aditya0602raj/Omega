---
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": minor
---

Fixed: Harden Linux Landlock and private `/tmp` shell confinement, MCP OAuth `.well-known` discovery, provider OAuth/auth CLI, chat `/rewind` safety and real `/redo`, LangGraph error secret redaction and deploy forwarded-env output, 100k OTLP egress accounting, default 429 retry with full jitter, indexed bounded memory writes, and HKDF-derived encrypted dreaming receipts.

Upgrade: `ModelStreamInterruptedError` and `FileDreamReceiptStore` accept backwards-compatible optional parameters (`bytesReceived`/metadata options on `ModelStreamInterruptedError`, and `FileDreamReceiptStoreOptions` as an optional second argument on `FileDreamReceiptStore`). Existing callers require no code changes; pass `{ resolveKeyMaterial }` or `{ keyMaterial }` to `FileDreamReceiptStore` to bind receipt encryption to a custom store key.
