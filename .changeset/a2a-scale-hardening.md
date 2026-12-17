---
"@omega/core": minor
"@omega/agent-harness": minor
---

Changed: Harden A2A and agent-ask scale behavior across conversation slots, trust-provider key caching, SSE stream lifetimes, signing keys, push notification durability, and handle store capacity. `TraceEventKind` adds `"remote_a2a.conversation_evicted"`, `remoteA2aAgent` adds optional `conversationStore`, `maxConversations`, and `conversationTtlMs` alongside `RemoteA2aConversationLimitError`, `RemoteA2aConversationSlot`, and `RemoteA2aConversationStore`, and `createRemoteA2aTool` / `createRemoteA2aSession` add optional `maxConcurrentConversations` and `completedSlotTtlMs`. This ships in a 1.x minor release by owner decision: Omega stays on 1.x.

Upgrade: Exhaustive switches on `TraceEventKind` should handle `"remote_a2a.conversation_evicted"`. Deployments running multi-replica A2A servers or requiring restart-durable push configs can configure `OMEGA_A2A_SIGNING_KEY_PEM` / `OMEGA_A2A_SIGNING_KEY_FILE` / `OMEGA_A2A_SIGNING_KEYRING`, `OMEGA_A2A_PUSH_STORE_DIR`, and optional `OMEGA_A2A_MAX_STREAM_MS`.

<!-- api-compatible: @omega/core#TraceEventKind - widened string literal union with the new remote_a2a.conversation_evicted kind; every existing kind is unchanged, so code that emits or compares existing kinds still compiles, and the Upgrade paragraph covers exhaustive switches -->
