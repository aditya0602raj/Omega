---
"@omega/memory": patch
"@omega/cli": patch
---

Fixed: `omega memory delete <id> --erase` on an id that is already gone no longer says `verified erased`. The text of such a record is gone too, so the command cannot see a copy of it in a tag or inside a longer text of another record. It now says that it found nothing under this id and that a copy in another record may not show. The exit status and the fields of `--json` and of the receipt stay as they were. A script that looks for the words `verified erased` can read `receipt.verified` and `receipt.found` from `--json` instead.
