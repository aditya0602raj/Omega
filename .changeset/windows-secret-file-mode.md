---
"@omega/cli": patch
---

Fixed: On Windows, `omega provider` and the account commands no longer refuse to load the saved `providers.json` or `account.json` with "it is group/other-accessible (mode 666)". Windows files have no POSIX group/other bits, and Node reports 0666 for every file there, so the check refused every saved file, and the suggested `chmod 600` could not fix it. The check is skipped on Windows, as the connections store already does; on macOS and Linux a group/other-readable secret file is still refused.
