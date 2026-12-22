---
"@omega/cli": patch
---

Fixed: closing the terminal, a `SIGTERM` or `/exit` while a turn runs now saves that turn. `omega chat --continue` shows the question and the reply so far, marked `[cut off: the chat closed before this turn finished]`. Before, the chat printed "session saved" but the running turn was in no saved session, and on a signal the process ended before its shutdown had finished. The chat now exits with code 143 on `SIGTERM` and 129 on a hang-up, within the same 1.5 seconds.
