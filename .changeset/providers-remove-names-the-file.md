---
"@omega/cli": patch
---

Fixed: `omega providers remove <id>` no longer guesses when both the global and the project `models.json` list the id. It used to remove the global entry and its stored key when the project folder was not trusted, without naming the file first. It now removes nothing, names both files and asks for `--global` or `--project`.
