---
"@omega/cli": patch
---

Fixed: an approval card in chat now offers only the choices that will hold. A command on a path outside the workspace offered "this session" and then asked again on the next identical call; its card now offers once, `always` and deny. A command with code on standard input, a link to a place outside the workspace, hidden characters, a line that could not be checked in advance, or a directory you have not trusted offers once or deny. These calls, and one that runs in a folder outside the workspace, also ask again where an `always` rule was saved earlier.

Fixed: the full-screen chat no longer asks about a task tree you asked for. A request written without capitals, after a sentence that says something has not worked, counts as asking again. So does Omega's own prompt to continue a task tree when a background lane finishes: it covers the one drive it names, for a tree this chat started. A tree that came back with a resumed session, and any other call, still ask.
