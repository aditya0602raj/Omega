---
"@omega/agent-harness": minor
"@omega/core": minor
"@omega/memory": minor
"@omega/studio-protocol": minor
---

Added: promotion verdict fields (`PromotionVerdict`, `PromotionVerdictDecision`, `PromotionVerdictInput`, `DecidePromotionInput.verdict`, `PromotionDecision.verdict`, `RunRecordV1.evidence.verdictId`), agent memory policy controls (`embedder`, `permissionMode`, `rememberApproval`, `OmegaAgentPurgeResult.busySessions`), and Studio LangGraph parity fields (`StudioRunStoreSearch.query` and widened `StudioThreadStateUpdate.values` accepting any non-null `JsonValue`).

<!-- api-compatible: @omega/studio-protocol/client#StudioThreadStateUpdate.values - widened from JsonObject to JsonValue; every existing JsonObject caller stays valid -->
<!-- api-compatible: @omega/studio-protocol#StudioThreadStateUpdate.values - widened from JsonObject to JsonValue; every existing JsonObject caller stays valid -->

Upgrade: consumers reading `StudioThreadStateUpdate.values` should narrow `JsonValue` before assuming an object shape; existing callers writing a `JsonObject` need no changes.
