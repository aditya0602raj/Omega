---
"@omega/core": minor
"@omega/cli": patch
---

Added: `ChatCompletionsCompatibleOptions` and `OpenAIAdaptiveProviderOptions` take `keepsTurnHints` so Chat Completions routes can retain mid-trajectory turn hints in place for prefix-cache and recurrent-state reuse (defaulting to off on direct Chat Completions routes so existing wire bytes stay unchanged, and enabled by `omega chat` gateway and custom providers alongside `compactTurnHints`). Chat Completions serialization also folds `omegaTurnHintInline` reminders into preceding `user` turns or trailing `user` reminder messages after `assistant` or `tool` turns so consecutive message prefixes remain append-only without modifying `role: "tool"` payloads.
