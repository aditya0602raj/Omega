---
"@omega/cli": patch
---

Fixed: in line mode (`omega chat --no-tui`), Ctrl-C now stops the running answer, `!` command or slash command (`/compact`, for example) and returns to the prompt. It used to do nothing until the answer finished and then end the chat. At an idle prompt Ctrl-C still ends the chat with exit status 0, so `omega chat --no-tui && next` goes on.
