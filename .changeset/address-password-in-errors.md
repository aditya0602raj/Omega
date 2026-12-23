---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: when a model address holds a name and password (`https://name:password@host/v1`), the error of a failed model call no longer shows them. Node refuses such an address and quotes it whole, so the password reached `error` in `omega chat --json`, the result of `omega society run --json`, the error of `omega run`, `fusionError`, the trace and, for an address that does not parse, the saved session. The address now reads `https://[redacted]@host/v1` in all of them. Every other error keeps its words, `fetch failed` included.

Upgrade: nothing to do. A `fetch` you pass to a provider yourself is called as before, and its errors are not changed.
