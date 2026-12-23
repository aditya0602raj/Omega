---
"@omega/cli": patch
---

Fixed: two `omega models` or `omega providers` commands that change the same `models.json` at the same time no longer undo each other. Each command now locks the file while it reads, edits and writes it, and `omega providers add --key-stdin` waits for the key first. Before, an entry one command had reported as added could be missing afterwards. If another command holds the file for more than 5 seconds, the second one changes nothing, says so and exits 1.
