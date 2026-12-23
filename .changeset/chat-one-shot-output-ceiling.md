---
"@omega/cli": patch
---

Fixed: a prompt given as an argument (`omega chat "..."`) no longer asks every model for 65,536 output tokens. A model that can write less refused the call. With no `--max-output-tokens`, the call now asks for the output limit known for the model (at most 65,536), such as `maxOutputTokens` in `models.json`, and leaves the limit to the server when it is not known, as an interactive session does. A route that takes no limit, such as a ChatGPT login, is sent none.
