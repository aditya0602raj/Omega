---
"@omega/memory": minor
---

Added: `OMEGA_PGVECTOR_BRIDGE=tcp` opts TCP connection URLs into a built-in bounded TCP connection pool, one per bridge, sized by `PsqlBridgeOptions.maxConnections` (or `OMEGA_PGVECTOR_MAX_CONNECTIONS`, 4 by default) and queuing excess statements in FIFO order. The pool does not read libpq settings (`.pgpass`, `sslrootcert`, `PGSSLMODE`), so the `psql` bridge stays the default. It authenticates with trust, cleartext or SCRAM-SHA-256 and refuses MD5 password authentication; leave `OMEGA_PGVECTOR_BRIDGE` unset to reach an MD5-only server through `psql`.
