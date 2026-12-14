---
"@omega/studio-protocol": minor
"@omega/studio-ui": minor
---

Added: durable `run.steer` audit receipts (storing message length and SHA-256 only, never message text), core steer trace reconciliation into optional `steers` rows on run inspection views and Chat replies, thread-scope enforcement on the steer route, and durable steer row rendering in Studio story and Chat views.

<!-- api-compatible: @omega/studio-protocol#StudioReceiptAction - widened string literal union with new run.steer action -->
<!-- api-compatible: @omega/studio-protocol/client#StudioReceiptAction - widened string literal union with new run.steer action -->
