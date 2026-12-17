---
"@omega/cli": patch
---

Fixed: CLI chat, hooks, MCP, doctor, deploy, worker and TrajectDB reliability fixes. `omega worker` reports queued runs whose spec names an undeclared tool or skill and drains the rest of the queue; `omega worker --capabilities` names the project's capabilities file.
