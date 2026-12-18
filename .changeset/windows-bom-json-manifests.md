---
"@omega/cli": patch
---

Fixed: `omega.capabilities.json` and `omega.agent.json` saved with a UTF-8 byte order mark (Windows Notepad, PowerShell `-Encoding UTF8`) are read instead of failing. A capability manifest that is not JSON now names the file and the syntax problem instead of crashing with a raw `SyntaxError` that quoted the start of the file.
