---
"@omega/cli": patch
---

Changed: when `config.json` or another entry of `~/.omega` is a link to a file or folder in the workspace, such as your dotfiles, every command asks there where someone can answer, no answer is remembered, and the question says that the command can change Omega's own settings. An edit of that file asks each time, in auto-edit mode too. Scripts without a terminal and full access work as before.
