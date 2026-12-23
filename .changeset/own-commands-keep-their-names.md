---
"@omega/cli": patch
---

Fixed: your own signed skill or saved workflow keeps its command when a newer built-in has the same name. With your own `/pr`, `/build` or `/state`, version 1.9.0 ran yours; the built-in commands added since would have run in its place. Yours runs again, typed, from the menu, in line mode and with `-p`. The menu shows both, and `/omega:pr` runs the built-in one. The `/omega:` form works for every built-in command.
