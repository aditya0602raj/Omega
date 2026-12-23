---
"@omega/cli": patch
---
Fixed: when a command ran and the sandbox then found a change to a protected path, the card now says that the command ran and that its other changes stay. It used to say that the command did not run and that nothing was changed. The code of the card is `TUI-TOOL-014`.
