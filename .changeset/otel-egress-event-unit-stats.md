---
"@omega/core": minor
---

Added: `OtelEgressStats.exportedEvents` and `OtelEgressStats.droppedEvents` report delivered and dropped trace events in the same unit as `recorded`, so `stats()` shows exactly how much an `OtelEgressSink` lost (for example to `queue_full` under many concurrent runs). `exported` still counts spans.

Upgrade: Code that builds its own `OtelEgressStats` object, such as a test double or a wrapper sink's `stats()`, must now set `exportedEvents` and `droppedEvents` (with the same five reasons as `dropped`). To read loss, compare `recorded` with `exportedEvents` and `droppedEvents` instead of with `exported`, which counts spans.
