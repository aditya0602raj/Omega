---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Windows a `commandDenylist` rule for a program, and a deny or ask rule of a command approval policy, also cover the program named with its ending or its folder (`rm.exe`, `RM.CMD`, `C:\tools\rm.exe` for `rm`). Allow rules still match only the name as written.

Upgrade: nothing to change in `@omega/core` policies. A rule written as `rm.exe` keeps working and now covers `rm` too on Windows.
