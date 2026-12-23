---
"@omega/cli": patch
---

Fixed: `omega chat` refuses an on/off flag given a value, such as `--preaction-deny=true` or `--preaction-deny false`. The joined form was accepted and the setting stayed off, and the spaced form added the word to the prompt. The refusal names the flag and says to give it on its own or leave it out. A prompt that starts with `true` or `false` right after such a flag goes after `--`.
