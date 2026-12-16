---
"@omega/cli": patch
---

Fixed: `omega chat --model github-copilot/<model>` with a GitHub Copilot OAuth login now exchanges the stored GitHub token for a Copilot API token before calling the Copilot chat API, as `--backend github-copilot` already did, and exchanges on the GitHub Enterprise host saved with the login. `omega login xai --oauth --client-id <id>` and `omega login google --oauth --client-id <id>` (or the client ID from `OMEGA_OAUTH_XAI_CLIENT_ID` / `OMEGA_OAUTH_GOOGLE_CLIENT_ID`) now save that client ID with the login, so a token refresh sends the same client ID instead of Omega's placeholder.
