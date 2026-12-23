---
"@omega/cli": patch
---

Fixed: text typed while `omega chat` starts is kept. It is in the message box when the chat opens, and a line ended with Enter is sent once the chat is ready. When the chat opens on the trust card or on setup, the text waits in the message box and nothing is sent. Before, everything typed in the first seconds was dropped.
