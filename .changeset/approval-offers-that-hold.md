---
"@omega/cli": patch
---

Fixed: an approval card in chat now offers only the choices that will hold. A command on a path outside the workspace offered "this session" and then asked again on the next identical call; its card now offers once, `always` and deny. A command with code on standard input, a link that leaves the workspace, a line that could not be checked in advance, or a directory you have not trusted offers once or deny. An `always` rule saved earlier for a command with code on standard input or for such a link asks again, because the rule names only the command.

Fixed: the full-screen chat no longer asks about a task tree you asked for. A request written without capitals, after a sentence that says something has not worked, counts as asking again. So does Omega's own prompt to continue a task tree when a background lane finishes: it covers the one drive it names, for a tree this chat started. A tree that came back with a resumed session, and any other call, still ask.
