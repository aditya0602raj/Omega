---
"@omega/core": minor
"@omega/cli": patch
---

Added: `describeMcpError` gives the operator-facing text of an MCP error. An MCP HTTP request that gets no response still fails with "MCP HTTP request failed.", and the error now carries the server's origin on `server` and an allow-listed socket code, such as `UND_ERR_SOCKET`, on `cause.code`. The chat MCP status and failure notes show both; the path, query, userinfo and raw rejection stay out.
