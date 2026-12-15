---
"@omega/core": minor
"@omega/memory": patch
"@omega/cli": patch
---

Changed: Harden scale and runtime behavior across TrajectDB batching, memory dreaming deduplication, sandbox orphan reaping, elastic society exits, transient 429 retries, remote A2A conversation stores, large-diff TUI approvals, workflow wait-resume prompts, and the Python LangGraph starter bridge. `TraceEventKind` adds `"remote_a2a.conversation_evicted"`, and `remoteA2aAgent` adds optional `conversationStore`, `maxConversations`, and `conversationTtlMs` alongside `RemoteA2aConversationLimitError`, `RemoteA2aConversationSlot`, and `RemoteA2aConversationStore`.


<!-- api-compatible: @omega/core#TraceEventKind - additive trace event literal "remote_a2a.conversation_evicted"; existing trace consumers remain source-compatible -->

Upgrade: Exhaustive switches on `TraceEventKind` should handle `"remote_a2a.conversation_evicted"`. Callers using `remoteA2aAgent` at high concurrency can supply a custom `conversationStore` or tune `maxConversations` / `conversationTtlMs`, and TrajectDB sinks can tune `maxTrackedRuns` / `batchSize` via `createTrajectDbRuntimeSink`.
