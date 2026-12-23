---
"@omega/cli": patch
---

Fixed: with a ChatGPT login, `omega chat` says once that an output limit you set with `OMEGA_MAX_OUTPUT_TOKENS` or `--max-output-tokens` is not used, because that service takes none. The line goes to stderr for a single question and for piped input, and is a message in the full screen. Before, the limit had no effect and nothing said so. With an API key the limit is sent as before.
