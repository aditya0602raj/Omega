---
"@omega/cli": patch
---

Changed: chat offers `<server>_mcp_resources` only when that server declares the MCP `resources` capability, and `<server>_mcp_prompts` only when it declares `prompts`. The tools still refresh live lists on each call and appear after a reconnect that declares the capability.

Upgrade: a tools-only MCP server now adds only its declared tools to each model request, so existing chats send smaller tool schemas without changing resource or prompt access on servers that advertise them.
