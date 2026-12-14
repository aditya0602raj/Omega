---
"@omega/core": minor
"@omega/workflow-graph-provider": minor
---

Changed: added per-round deadline/abort racing, `ctx.signal` propagation, and `circuitBreakerFailureRatio` to `runElasticSociety`; added `followTimeoutMs`, `returnImmediately: true`, and best-effort `CancelTask` on failure to `remoteA2aAgent`; added lease expiry, heartbeat renewal (`renewWorkflowRunClaim`), and operator `forceReleaseWorkflowRunClaim` to workflow run claims; converted `FileOmegaDurableTaskJournalStore` to append-only JSONL with O(1) indexing, `prune()`, and transparent legacy JSON migration; added incremental delta checkpointing, `appendCheckpoint()`, and default retention (`maxCheckpoints`) to workflow thread checkpointers and run stores; added indexed `findByMetadata()`, paged `listWaitingExpiryCandidates()`, and bounded LRU caching (`maxCachedRuns`) to `WorkflowRunStore` and `@omega/workflow-graph-provider`.

Upgrade: all new options (`circuitBreakerFailureRatio`, `followTimeoutMs`, `leaseMs`, `claimLeaseMs`, `maxCheckpoints`, `maxCachedRuns`) and store methods (`prune`, `appendCheckpoint`, `findByMetadata`, `listWaitingExpiryCandidates`) are optional and backwards-compatible; pre-upgrade JSON tool journals, uncompressed workflow checkpoints, and workflow run claims without `leaseExpiresAt` are read and migrated transparently with no data loss. Callers that previously relied on unlimited per-run checkpoint retention in `createWorkflowCheckpointer` can pass `maxCheckpoints: Infinity`.
