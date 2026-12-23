---
"@omega/cli": patch
---

Fixed: when the model of a line-mode or one-shot `omega chat` turn makes the same tool call again and again with the same result, the turn now says why it ended without an answer: at a terminal in the chat, and for a script on standard error and in the `noAnswer` field of the `--json` record. Standard output and the exit status of a script stay as in 1.9.0. With `--lean`, or when a few such calls take turns, the turn went on until it was killed; it now ends too. The model is told to change its approach every third time and to answer after 15 such calls with nothing new in between, and the same call once more ends the turn. `OMEGA_TOOL_REPETITION_GUARD=advisory` keeps only the notices, and `off` turns both off, as in the full-screen chat.
