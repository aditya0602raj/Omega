---
"@omega/cli": patch
---

Fixed: resizing the terminal with the inline `omega chat` open redraws only the chat's own rows. Shrinking the window while an approval card, the slash menu or another tall panel was open erased the terminal's whole scrollback, the shell history from before the chat included; nothing is erased from the scrollback now. The screen ends with one input box or card at the new size, with no rows of the old size left above it. On a terminal that cuts lines instead of re-wrapping them (xterm, the Linux console, GNU screen), narrowing the window no longer removes the last messages.
