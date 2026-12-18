---
"@omega/core": minor
---

Added: `PermissionStore`, `InMemoryPermissionStore`, and `FilePermissionStore` add `consumePerCallGrant(input)` to atomically validate and revoke a matching active `per-call` permission grant under the store lock so concurrent processes cannot execute the same one-shot grant twice.
