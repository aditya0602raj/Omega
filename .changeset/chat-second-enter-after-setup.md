---
"@omega/cli": patch
---

Changed: in the full-screen chat, text typed right after `/setup`, `/tools` or `/login` waits for a second Enter. This holds for 0.6 seconds after the command has answered without opening a form, and the chat says so. What is typed in the same moment as another command that can open a form, such as `/cd` or `/theme`, stays in the message box in the same way, also when the form opens. A paste that comes together with a command that asks for a key is not used, and the chat says so. A draft that was already in the message box is sent as before.
