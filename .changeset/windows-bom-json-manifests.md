---
"@omega/cli": patch
---

Fixed: `omega run`, `omega validate` and `omega contract` read an `omega.agent.json` or `omega.capabilities.json` saved with a UTF-8 byte order mark (Windows Notepad, PowerShell `-Encoding UTF8`) instead of failing. `omega contract` now reports a missing or invalid spec the way `omega run` does. A capability manifest that is not JSON now names the file and the syntax problem instead of crashing with a raw `SyntaxError` that quoted the start of the file.
