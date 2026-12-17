---
"@omega/cli": patch
---

Changed: `omega chat` no longer shows two reduced-trust notices after the launch trust card. Choosing "run reduced" (or Esc) printed the card's note and then a second start-up line saying the same thing, pointing at a CLI command and adding "unless you chose full access". The card's note now also says what reduced means ("Commands and network tools ask before they run."), and the start-up line is left out right after the card. On the claude-code backend (a Claude subscription), the welcome box no longer promises "runs tools": a session that starts there says "chat only · this backend can't run tools or edit files" and leaves out the "try" examples that need tools, and a switch to it later (setup, `/model`) adds one note with the `omega code-worker chat --provider claude-code --task "…"` command for tasks that need tools.
