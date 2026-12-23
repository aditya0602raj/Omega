---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: on Windows, chat asks before a command that uses `//$HOST/share/file`, `//{a,b}/share/file` or another word that names a folder on another computer once the shell has filled it in.
