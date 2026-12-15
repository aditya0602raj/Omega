---
"@omega/memory": minor
---

Added: `CassandraStoreOptions.createKeyspace` (default `true`). `CassandraMemoryStore.open` now looks the keyspace up in `system_schema.keyspaces` first and sends no `CREATE KEYSPACE` when it already exists, so managed services that refuse keyspace DDL, such as DataStax Astra, work with a keyspace created up front. With `createKeyspace: false`, `open` never sends `CREATE KEYSPACE` and fails with a clear error when the keyspace is missing.
