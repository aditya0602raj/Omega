---
"@omega/cli": patch
---

Fixed: `omega chat` keeps text typed after it is launched and before its first screen appears. The text goes to the message box, also when the folder trust question or the login menu comes first. In a login menu that opens by itself, a digit or Enter chooses only when it is pressed alone: the menu has been on screen for 0.6 seconds and nothing else is typed for 0.3 seconds before and after it. So a message such as "3 bugs to fix" stays text and goes to the message box. After an arrow key, Enter and the digits act at once. The key field behind that menu saves a key when Enter is pressed at least 0.3 seconds after the last character, and a typed text with spaces goes to the message box. A menu opened with `/login` works as before.
