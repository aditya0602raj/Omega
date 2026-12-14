---
"@omega/core": minor
---

Added: `OtelEgressStats.exportedEvents` and `OtelEgressStats.droppedEvents` report delivered and dropped trace events in the same unit as `recorded`, so `stats()` shows exactly how much an `OtelEgressSink` lost (for example to `queue_full` under many concurrent runs). `exported` still counts spans.
