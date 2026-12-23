---
"@omega/core": patch
"@omega/cli": patch
"@omega/studio": patch
"@omega/agent-server": patch
"@omega/bench": patch
---

Fixed: Windows-style relative paths now work in plugin launchers, deploy bridge checks, Studio TypeScript diagnostics, red-green evidence, process display, home-directory shortening, MCP trust instructions and benchmark credential-file discovery. The Windows CI job also exercises path handling, saved files and CLI startup with a local model stub.

Upgrade: nothing to change. Existing command forms, output and saved-file formats remain compatible; Windows path spellings now follow the same behavior as their POSIX equivalents.
