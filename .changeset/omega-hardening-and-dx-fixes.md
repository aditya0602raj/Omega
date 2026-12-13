---
"@omega/core": minor
"@omega/memory": patch
"@omega/cli": patch
---

Fixed: harden local sandbox spawn exhaustion (`EMFILE`/`ENFILE`/`EAGAIN`) handling, MCP HTTP/SSE closed pooled connection recovery, concurrent chat project-memory and session transcript persistence warnings, tenant-bucket indexing with open-time upgrade backfill across Redis/MongoDB/FalkorDB/Memgraph/Cassandra memory stores, high-concurrency society dispatch (async throttled pruning, non-fsync queue default via optional `SocietyDispatchPlaneInput.durable`, and cached env secret masking), workflow resume missing-agent prechecks and cookbook recipes 30/38, Python LangGraph bridge error visibility and packaged CLI smoke gating, coding-agent skill package coordinates, and live checkout workspace aliases for `@future-agi/omega*`.
