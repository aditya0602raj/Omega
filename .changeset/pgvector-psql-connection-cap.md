---
"@omega/memory": minor
---

Added: `PsqlBridgeOptions.maxConnections` (and `OMEGA_PGVECTOR_MAX_CONNECTIONS` when it is not set) caps how many `psql` processes, and so Postgres connections, the pgvector and Supabase stores' bridge runs at once per process and connection string, 4 by default (1 to 128). Further statements queue, the statement timeout starts once a statement has a connection, and a connection the server refuses as full (`too many clients already` and the pooler forms) is retried with backoff for up to `timeoutMs`, so many concurrent agents cost latency instead of failed reads and writes.
