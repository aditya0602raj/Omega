---
"@omega/cli": patch
---

Fixed: resizing the terminal with the inline `omega chat` open redraws only the chat's own rows. Shrinking the window while an approval card, the slash menu or another tall panel was open erased the terminal's whole scrollback, the shell history from before the chat included; nothing is erased from the scrollback now. After one change of size the screen shows one input box or card at the new size, with no rows of the old size left above it, both when the chat can tell that the terminal re-wraps its lines, as tmux and VS Code do, and when the terminal cuts them, as xterm does. Many quick changes in a row can still leave old rows in tmux. Narrowing the window no longer removes the last messages in any terminal. In one the chat cannot name, most often behind ssh, it erases only the rows it drew: if that terminal re-wraps lines, a piece of the old input box's border can stay above the new box.
