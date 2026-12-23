---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: in the full-screen chat, a request whose connection the server closes before any of the answer is shown is now sent again over 8 to 10 seconds with every provider, so that a server that restarts does not cost the message. Before, an answer from OpenAI, Anthropic or Amazon Bedrock that had begun without any text was asked for again within 3.5 seconds at most. How often a request is sent does not change: `--max-retries` decides, 3 by default. In `@omega/core`, `connectionBackoff` has a new field for this, `includeCallerRule`: with `true`, a closed connection that your own `isAdditionalReplaySafe` lets through waits as long as one that Omega's rules let through.

Upgrade: nothing to change. `includeCallerRule` is `false` unless you set it, so a program that uses `connectionBackoff` together with its own `isAdditionalReplaySafe` keeps its waits.
