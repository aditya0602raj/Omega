---
"@omega/cli": patch
---

Fixed: `omega chat "hello"` at a terminal names a next step for a 403, a server error, a broken-off answer and an empty answer, in place of "Fix the cause above". There, an error page in HTML is not printed any more, and the line for each retry shows the provider's words and not the start of its JSON. When the output goes to a file or a pipe, stdout keeps the texts of 1.9.0, and the next step and the cause are on stderr.
