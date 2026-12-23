---
"@omega/core": minor
"@omega/cli": patch
---

Changed: a request that is not sent again gets a second minute for its answer to begin. A request that gets no answer within a minute is normally sent a second time. One that is not, because the retries are off or used up or because it could act twice, now stays open for a second minute instead, so an answer that starts late still arrives and is paid for once. In the full-screen chat that is every request to Anthropic with its web tools on. If nothing comes, the turn fails after two minutes, before after one, and the error says that the request is not sent again. An answer that has begun and goes silent fails as before.

Upgrade: nothing to change. `firstByteTimeoutMs`, or `OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS`, still sets the minute.
