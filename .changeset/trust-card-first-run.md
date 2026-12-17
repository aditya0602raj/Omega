---
"@omega/cli": patch
---

Changed: the first-launch directory trust card is shorter and follows the standard confirm pattern: a question, the folder, one line of risk, the choices as a list, and one line of keys. The log path, contract version and repeated policy lines are gone from the card.

Changed: typing on the trust card is now paused until you choose, and the card says "Answer the trust check first, then type your message." Before, typed text was kept out of sight for the message box, Backspace could not remove it, and Enter was refused with no clear reason. A typed sentence still cannot decide trust: Enter waits for an arrow key, and the highlight stays on "run reduced".

Fixed: with `omega chat --backend claude-code`, the model no longer prints raw `<invoke>` tool-call markup and then waits for tool results that never come. That backend cannot run tools, so the model is now told so up front, and any tool call it writes anyway is replaced by one line that names the tool, says nothing ran, and points to `omega code-worker chat --provider claude-code --task "..."`, which runs one task with tools.
