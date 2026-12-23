---
"@omega/core": patch
---

Fixed: a mid-stream transport error that already carries its own `code` and `replaySafe` verdict (such as the CLI's `CodexTransportError`) now reaches the caller as it was thrown, instead of being wrapped in `ModelStreamInterruptedError`, so the transport's "do not send again" verdict is kept. Other mid-stream transport cuts are still wrapped.
