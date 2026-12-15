---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `edit_file` now fails closed when `oldString` or `newString` is omitted (on either the top-level fields or an `edits` item) instead of silently defaulting a missing `newString` to `""` and deleting the match. The error names the missing fields, leaves the file unchanged, explains how to retry with `edits`, and allows deletion only with an explicit `newString: ""`. CLI edit approval previews now reject omitted or non-string `newString` the same way instead of previewing a deletion diff.
