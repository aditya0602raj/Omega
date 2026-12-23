---
"@omega/cli": patch
---

Fixed: an approval card for a command in chat now offers only the choices that will hold. A command on a path outside the workspace offered "this session" and then asked again on the next identical call; its card now offers once, `always` and deny. It offers once or deny when a link is on the way to that path, also with `..` after the link, or when Omega cannot look at the path. A command with code on standard input, hidden characters, a line that could not be checked in advance, or a directory you have not trusted offers once or deny too. These calls, and one that runs in a folder outside the workspace, also ask again where an `always` rule was saved earlier. The card for a `!` line no longer offers "this session", which never applied to it.

Fixed: a path in the workspace that goes through a link to a place outside it now counts as outside when `..` follows the link, or when it names a file that does not exist yet. Chat asks about such a command, and `omega web` treats it like any other outside path.

Fixed: the full-screen chat no longer asks about a task tree you asked for. A request written without capitals counts as asking again after a sentence that reports what has not worked. After a sentence that tells Omega what not to do, it still asks. Omega's own prompt to continue a task tree when a background lane finishes counts too: it covers the one drive it names, for a tree this chat started. A tree that came back with a resumed session, and any other call, still ask.
