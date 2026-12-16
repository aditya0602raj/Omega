---
"@omega/core": patch
---

Fixed: a remote MCP `tools/call` no longer fails with "MCP HTTP request failed." (cause `UND_ERR_SOCKET`) when the server closed a pooled keep-alive connection while the process was busy. `McpHttpClient` and `McpSseClient` let the event loop read the server's close before sending a request that is not safe to resend, so it goes out on a live connection and the server receives it once.
