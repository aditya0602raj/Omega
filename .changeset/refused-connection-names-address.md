---
"@omega/cli": patch
---

Fixed: when no model server is running at an address on this computer, `omega chat` now says so. The full screen names the address and how to start the server, instead of asking you to check your internet connection. `omega chat "..."` adds the address to its message: `fetch failed: nothing is listening at 127.0.0.1:9100 (connection refused)`. The `--json` record and the events are unchanged. The full screen, line mode and `--json` now also obey `OMEGA_MODEL_RETRY=off`: a failed model call is not sent again, whatever `--max-retries` says.
