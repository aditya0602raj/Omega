---
"@omega/core": patch
---

Fixed: the floor of the secret read that the untrusted tool-result screen runs around a neutralised span now scans with its own frozen copy of the secret detectors it was recorded against, as its design requires, instead of the live `@omega/memory` detectors. A later change to those detectors no longer moves the floor, and its scan stays metered within the same per-call, total and deadline bounds.
