---
"@omega/cli": patch
---

Fixed: `omega chat` refuses a one-dash argument it does not read, such as `-m gpt-5`. The flag was dropped, its value was added to the prompt and the default model answered. The refusal suggests the full flag (`-m` is `--model`, `-b` is `--backend`, `-c` is `--continue`, `-s` is `--session`). `-p <prompt>` and `-h` work as before. A prompt that itself starts with `-` was dropped without a word; it now goes after `--`, as in `omega chat -- "- milk"`.
