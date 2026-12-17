---
"@omega/core": minor
"@omega/cli": minor
---

Added: opt-in `ModelRetryOptions.resendMidReasoningStreamError`, `LocalSandboxPolicy.extraReadOnlyPaths`, `LocalSandboxPolicy.preserveBackgroundServices`, `Sandbox.preservesBackgroundServices`, `RunShellJobsOptions.preserveServices`, SSE comment-only keepalive filtering in `modelCall`, sticky `promptCacheKey` propagation in `AnthropicMessagesProvider`, and Anthropic-native `/v1/messages` gateway defaults for OpenRouter.

Changed: tightened default inline command output budgets (`COMMAND_OUTPUT_DEFAULT_CHARS` from 25,000 to 10,000, `COMMAND_STDERR_DEFAULT_CHARS` from 15,000 to 4,000, and `COMMAND_OUTPUT_HEAD_SHARE` from 0.8 to 0.6) while keeping full output saved to `.tool-output/`, and formatted `shell` results as compact plain text for the model.

Upgrade: callers expecting the previous 25,000-character inline `shell` stdout cap can pass `maxOutputChars: 25_000` to `createBaselineBashTools`; callers preferring OpenAI chat-completions on OpenRouter can set `OMEGA_ANTHROPIC_NATIVE=0`.
