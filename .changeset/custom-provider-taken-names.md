---
"@omega/cli": patch
---

Fixed: a custom provider can no longer take a name that chat already uses for a built-in backend, such as `local` or `offline` (echo), `lms` (LM Studio) or `claude` (Anthropic). `omega providers add --id local` was accepted, and then `omega chat --backend local` answered from the built-in backend instead. `omega providers add` now refuses such an id, and an id made from the address avoids it.

If a `models.json` you already have defines such a provider, the file still applies, but that provider is shown as not in use in `omega providers list` and `omega models validate`, and a chat that names it is refused with nothing sent, both at the start and with `/model <id>/<model>` inside a running chat, which used to switch to the built-in backend and say it had worked. Remove it with `omega providers remove <id>` and add it again under another id, or name the built-in backend (`--backend echo`, `--backend anthropic`).
