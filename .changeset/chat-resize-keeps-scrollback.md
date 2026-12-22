---
"@omega/cli": patch
---

Fixed: resizing the terminal with the inline `omega chat` open redraws only the chat's own rows. Shrinking the window while an approval card, the slash menu or another tall panel was open erased the terminal's whole scrollback, the shell history from before the chat included; nothing is erased from the scrollback now. The screen ends with one input box or card at the new size, with no rows of the old size left above it, in a terminal the chat can tell re-wraps its lines (tmux, iTerm2, Terminal, VS Code, kitty, Ghostty, WezTerm, Alacritty, foot, GNOME Terminal, Konsole, Windows Terminal) and in one that cuts them (xterm, the Linux console, GNU screen). Narrowing the window no longer removes the last messages in any terminal. In one the chat cannot name, most often behind ssh, it erases only the rows it drew: if that terminal re-wraps lines, a piece of the old input box's border can stay above the new box.
