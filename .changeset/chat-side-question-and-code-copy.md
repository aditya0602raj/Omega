---
"@omega/cli": minor
---

Added: in `omega chat`, `/btw <question>` asks a quick side question about the conversation. It answers from the current context with read-only tools, and the question and answer are not added to the conversation, the saved transcript or memory. `/side <note>` still adds an instruction carried into later turns; `/btw` is no longer its alias. `/copy code [n]` copies one fenced code block of the latest reply, or lists the blocks when there are several. `/branch` now says that `/fork` branches the conversation. The full-screen terminal can keep the terminal's own cursor at the input for screen magnifiers (the `hardwareCursor` preference), and `/access on` turns it on.
