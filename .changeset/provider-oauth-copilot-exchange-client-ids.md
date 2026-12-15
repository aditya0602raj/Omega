---
"@omega/cli": patch
---

Fixed: a GitHub Copilot OAuth login now works for chat. Omega exchanges the stored GitHub token for a short-lived Copilot API token at `/copilot_internal/v2/token` (on `api.<host>` for GitHub Enterprise), sends chat requests with that token, renews it a minute before it expires and once after a `401`, and uses the API endpoint the exchange names. `omega login xai --oauth` and `omega login google --oauth` without your own registered OAuth client (`--client-id`, `OMEGA_OAUTH_XAI_CLIENT_ID` or `OMEGA_OAUTH_GOOGLE_CLIENT_ID`) now stop with exit code 2 and say what to pass, instead of sending Omega's unregistered placeholder client ID to the provider. The browser sign-in listens for the loopback callback before it opens the browser, so a fast redirect is not lost.
