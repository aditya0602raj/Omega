---
"@omega/cli": patch
---

Fixed: in-TUI `/login` (Claude Code, OAuth, and credential reuse) now recovers sessions that failed startup (`[TUI-STARTUP-001]`) in-place via `retryStart` instead of failing with `[TUI-PROVIDER-001]`. Upgrading from a quarantined Claude subscription token safely updates a stale `backend: "anthropic"` default when no fallback Anthropic credential exists, warns when a project `.omega/chat.config.json` overrides `backend`, and surfaces direct `claude-code` fixes on startup failure cards.
