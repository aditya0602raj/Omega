---
"@omega/cli": minor
---
Changed: when the connection drops inside an answer, `omega chat` now says so: `The connection dropped before the answer was complete.`, that the part shown is kept, and how to go on (`continue`, or `/retry` to ask again). A one-shot run prints the command that continues the session. When its output is not a terminal, standard output keeps the text 1.9.0 printed, and the new lines go to standard error. Its `--json` record has the new cause `connection-dropped`. Before, the full screen suggested another model and line mode only said that the turn failed. A connection that drops while no text was shown gets the same line in the full screen.

Fixed: the full-screen chat asks once more for an answer that was cut after some text and puts the new answer in its place. 1.9.0 has code for this that never ran in the installed command. When the new answer is cut too, or is refused, the longer part comes back and is kept in the session.
