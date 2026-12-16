---
"@omega/cli": patch
"@omega/agent-harness": minor
---

Fixed: the published CLI lists Playwright as an optional dependency instead of an optional peer, so `npm i -g @future-agi/omega` installs it next to the CLI, where the browser tools load it. Playwright downloads no browser on install: `npx -y playwright@1.65.1 install chromium` installs the Chromium build it launches, and every browser-unavailable message now names that command.
