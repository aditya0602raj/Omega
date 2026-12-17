---
"@omega/core": minor
---

Added: Structured metadata on `ModelStreamInterruptedError` (`eventsReceived`, `bytesReceived`, `transportCut`, `cause`), `isStreamTransportCutError`, `ModelStreamInterruptedDetails`, `SseStreamContext` for `readServerSentEventData`, and opt-in `resendStreamCutAfterOutput` retry handling on `ModelRetryOptions` and `RuntimeModelRetryOptions`.

Changed: Mid-stream transport cuts after partial SSE output on Chat Completions, Responses, Anthropic Messages, and Vertex Gemini streams now throw `ModelStreamInterruptedError` (with `transportCut: true` and the underlying error as `cause`) instead of raw transport errors; post-output retry remains off by default unless `resendStreamCutAfterOutput: true` is configured, and exhausted stream-cut, gateway-error, and connection resends are marked retries-exhausted so outer runtime retries do not re-enter.

<!-- api-compatible: @omega/core#ModelRetryOptions - only adds optional resendStreamCutAfterOutput?: boolean (defaults to false); existing callers and option objects stay valid -->
<!-- api-compatible: @omega/core/testing#ModelRetryOptions - only adds optional resendStreamCutAfterOutput?: boolean (defaults to false); existing callers and option objects stay valid -->
<!-- api-compatible: @omega/core#ModelStreamInterruptedError.constructor - only adds an optional trailing details parameter -->
<!-- api-compatible: @omega/core#readServerSentEventData - only adds an optional trailing context parameter -->
