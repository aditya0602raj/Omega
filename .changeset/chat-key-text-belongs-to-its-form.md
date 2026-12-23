---
"@omega/cli": patch
---

Changed: in the full-screen chat, `/setup`, `/connect <name>` and `/model <name>` run at their own Enter in every terminal, as `/login` does, and what you type behind them goes to the field that they open. What you type at the menu of `/login` is not shown and no longer goes into your message. Choose "Use an API key" and it is in the key field; close the menu and it is gone. `/connect <model provider>`, for example `/connect openai`, opens the same menu as `/login openai`, and so does `/setup` while no model provider is connected. Otherwise `/setup` says at its end that no key field is open. A key that you paste right after a command that opened no field is not used once, and the chat says so. The saved copy of an unsent message leaves out only what looks like a key; all other words stay in it, long ones such as paths, commit ids and web addresses too.
