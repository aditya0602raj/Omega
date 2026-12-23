---
"@omega/cli": patch
---

Added: `/login` now lists detected ChatGPT (Codex), Anthropic Claude Code, and GitHub Copilot sign-ins as separate rows ahead of API keys, shows a Claude Code row on macOS when `claude` is on `PATH` without opening the Keychain before you pick it, announces a found local sign-in on interactive `omega setup` and `omega login` (requiring an explicit pick rather than bare Enter), shows `found, not used yet` in `omega auth status` and `omega provider list`, and lets browser OAuth accept a pasted redirect URL immediately while distinguishing refused, expired, and unreachable sign-in failures.

Security: `omega setup` now checks managed login policy before storing any vendor API key, and headless `omega login --oauth` no longer switches to device-code flow when managed login policy allows only browser sign-in.
