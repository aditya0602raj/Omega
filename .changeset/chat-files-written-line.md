---
"@omega/cli": patch
---

Fixed: the chat no longer reports a file as written when the write failed. After an edit whose text was not found, or a file write that the tool refused, the turn still ended with `Files written and checked:` and the name of that file, and the `completionFileCheck.written` field of `--json` named it too. Both now name only files whose write succeeded. A file that a shell command writes is named only when the command ended with exit code 0 and the file changed during the turn. The note under displayed code no longer counts a failed edit as an applied change.
