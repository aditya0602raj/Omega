# omega auth
<!-- page: type=reference status=ready applies-to=cli -->

`omega auth` manages stored model-vendor credentials in `~/.omega/connect.json` (mode `0600`, inside a `0700` directory, scoped by `$OMEGA_HOME` and `$OMEGA_PROFILE`). Every secret is redacted before display. For the top-level shorthand entry point, see [`omega login`](login.md). For provider tables and TUI `/login` details, see [Set up and log in](../../chat/setup-and-login.md).

## Synopsis

<!-- verified-by: packages/cli/src/connect/oauth-providers.test.ts -->
```text
omega auth login [--<vendor> | <vendor> | --provider <id>] [--api-key [<key>]] [--key <value>] [--token <token>] [--base-url <url>] [--account <label>] [--yes]
omega auth login [--<vendor> | <vendor> | --provider <id>] [--oauth | --pkce] [--device | --headless | --browser] [--enterprise-url <url>] [--client-id <id>] [--scopes <list>] [--account <label>] [--accept-subscription-terms] [--json]
omega auth login --anthropic --reuse
omega auth login --openai --reuse [--accept-subscription-terms]
omega auth status [--json]
omega auth list [--json]
omega auth providers [--json]
omega auth switch <provider> [--json]
omega auth remove <provider> [--json]
omega auth refresh [provider] [--json]
omega auth logout [--<vendor> | <vendor>] [--yes]
omega auth logout --claude-token [--yes]
omega auth --help
```

## Subcommands

### `omega auth login`

Authenticates a vendor and persists its credential in `~/.omega/connect.json` (mode `0600`). If no vendor is specified, the vendor defaults to `anthropic`. An unknown vendor name is refused immediately with exit code `2` before touching the store.

#### API-key mode (default)

Stores a vendor API key:

- Pass `--key <value>` for non-interactive use, or omit it in a terminal to paste the key into a masked prompt.
- Runs local backend resolution (no network request) and prints the redacted preview (`secret(<vendor>-apiKey:…<last4>)`) and default model.

#### OAuth / subscription mode (`--oauth`)

Runs OAuth 2.0 PKCE S256 (browser loopback) or headless device-code / manual code-paste for any vendor in `CONNECT_OAUTH_PROVIDERS`:

- `anthropic` — Sign in with Claude Pro / Max (browser PKCE on `claude.ai/oauth/authorize` + headless code-paste fallback, automatic token refresh; for metered Console billing use `omega login anthropic --api-key`, or reuse a local Claude Code CLI with `--reuse`)
- `openai` — Sign in with ChatGPT (browser PKCE on `http://localhost:1455/auth/callback` + RFC 8628 device-code flow)
- `github-copilot` — GitHub Copilot Device OAuth (`github.com/login/device`, plus GitHub Enterprise via `--enterprise-url` or `GH_HOST`) + browser PKCE option; chat requests use a short-lived Copilot API token that Omega exchanges for the stored GitHub token at `/copilot_internal/v2/token` and renews before it expires
- `xai` — xAI SuperGrok / X Premium device-code OAuth with automatic token refresh (+ browser PKCE option); needs your own registered xAI OAuth client: pass `--client-id` or set `OMEGA_OAUTH_XAI_CLIENT_ID`, or sign-in stops with exit code `2` before contacting xAI
- `google` — Google Gemini AI Ultra (**pilot**, Sign in with Google: browser PKCE against `accounts.google.com` + device-code flow via `oauth2.googleapis.com/device/code`; needs your own registered Google OAuth client: pass `--client-id` or set `OMEGA_OAUTH_GOOGLE_CLIENT_ID`, or sign-in stops with exit code `2` before contacting Google; displays Google's Unpaid Services Terms warning that prompts/code may be logged for training)
- `openrouter` — OpenRouter OAuth PKCE (`openrouter.ai/auth`) exchanging the code for a user-owned API key

**Validation order (fail-closed):**

1. **Vendor check first:** if `<vendor>` is not in `CONNECT_OAUTH_PROVIDERS` (for example `omega auth login --groq --oauth`), Omega immediately prints:
   ```text
   OAuth sign-in isn't available for groq; use `omega login groq --api-key`.
   ```
   to stderr and exits `2`. No terms notice is ever displayed for an unsupported vendor.
2. **Per-vendor terms gate:** each OAuth vendor displays **only its own** terms notice and records acceptance per vendor (`tosAcknowledgedVendors`) in `~/.omega/connect.json`. Accepting OpenAI's terms never silently accepts Google's Unpaid Services Terms or another vendor's terms.
3. **Non-interactive acknowledgment (`--accept-subscription-terms`):** in non-interactive shells or CI, `--yes` alone is refused with an explanation that `--yes` does not bypass vendor subscription terms. Pass `--accept-subscription-terms` to acknowledge that vendor's terms explicitly.
4. **Automatic token refresh:** stored OAuth tokens with a `refreshToken` are refreshed proactively (within 60s of expiry) and on HTTP `401` using atomic compare-and-set updates to `~/.omega/connect.json`.

#### Reuse mode (`--reuse`)

- `--anthropic --reuse`: verifies that the user's own `claude` binary is on `PATH` and prints the `omega code-worker chat --provider claude-code` route. Reads no Claude credentials and stores nothing.
- `--openai --reuse`: imports an existing local Codex credential read-only into Omega's store (terms-gated; never modifies the source store).

### `omega auth status`

Reports the credential store path, whether subscription/OAuth terms have been acknowledged, active Future AGI AI Gateway configuration, every supported Connect vendor's state (`oauth`, `apiKey`, environment fallback, or `not configured`), expiry timestamps, enterprise host metadata (for GHE Copilot), and whether `claude` is on `PATH`.

- **Never prints secrets:** stored credentials show only a redacted preview (at most the final four characters; values shorter than eight characters show no tail).
- Pass `--json` for machine-readable output.


### `omega auth list`

Lists all configured providers in the multi-provider auth keyring alongside their auth method (`api-key`, `token`, `oauth`, `device`), active marker, optional `--account` label, and token expiry status without printing secrets. Pass `--json` for machine-readable output.

### `omega auth providers`

Displays the supported provider catalog (`future-agi`, `openai`, `anthropic`, `google`, `github-copilot`, `openrouter`, `custom`) with canonical pricing metadata and supported authentication modes. Pass `--json` for machine-readable output.

### `omega auth switch <provider>`

Sets `<provider>` as the active default provider in the auth keyring so subsequent CLI and chat sessions use it by default. Pass `--json` for machine-readable output.

### `omega auth remove <provider>`

Deletes the stored credential entry for `<provider>` from the multi-provider auth keyring without touching environment variables. Pass `--json` for machine-readable output.

### `omega auth refresh [provider]`

Refreshes an expiring or expired OAuth token for `[provider]` (or the active provider when omitted) using its stored `refresh_token`. Pass `--json` for machine-readable output.

### Multi-provider login flags

When using `--provider <id>` with `omega auth login` or `omega login`:

- `--pkce` — Alias for `--oauth` to run standards-compliant OAuth 2.0 PKCE.
- `--account <label>` — Attach a human-readable account label (for example `work` or `personal`) to the stored credential.
- `--scopes <list>` — Space- or comma-separated OAuth scopes to request instead of the provider default.
- `--token <token>` — Store a bearer token directly without interactive prompts.
- `--base-url <url>` — Store a custom API or gateway base URL with the credential.

### `omega auth logout`

Removes a stored vendor credential from `~/.omega/connect.json` without affecting environment variables or other vendors:

- `omega auth logout <vendor>` or `omega auth logout --<vendor>`: removes `<vendor>`'s stored API key or OAuth token. If nothing is stored for `<vendor>`, prints `No <vendor> credential stored; nothing removed.` and exits `0`.
- `omega auth logout --claude-token [--yes]`: removes only a stored Anthropic OAuth token after asking for confirmation (`y`), or non-interactively with `--yes`. Never removes an Anthropic API key or any other vendor entry.

### Multi-provider keyring (`list`, `providers`, `switch`, `remove`, `refresh`)

These subcommands manage the multi-provider keyring in `~/.omega/auth.json` (mode `0600`), which holds credentials stored by [`omega login --provider <id>`](login.md#multi-provider-login-omega-login---provider-id). Provider IDs are `future-agi`, `openai`, `anthropic`, `google`, `github-copilot`, `openrouter`, and `custom`. Tokens are always shown masked.

- `omega auth list [--json]` lists every provider with its state (`not connected`, or auth method, masked token, `auto-refresh` when a refresh token is stored, and `ACTIVE` for the default provider).
- `omega auth providers [--json]` is an alias of `omega auth list`.
- `omega auth switch <provider> [--json]` makes a connected provider the active default. Exits `1` if the provider is not connected.
- `omega auth remove <provider> [--json]` deletes that provider's stored credential. Prints `Provider <id> was not connected.` and exits `0` when nothing is stored.
- `omega auth refresh <provider> [--json]` forces an OAuth token refresh using the stored refresh token. Exits `1` with `Refresh failed: <reason>` on error.

An invalid or missing `<provider>` for `switch`, `remove`, or `refresh` exits `1`.

## Flags

| Flag | Subcommand(s) | Description |
| --- | --- | --- |
| `--<vendor>`, `<vendor>` | `login`, `logout` | Target vendor ID or alias (`anthropic`/`claude`, `openai`/`codex`/`gpt`, `github-copilot`/`copilot`/`github`, `xai`/`grok`, `google`/`gemini`, `openrouter`, `groq`, etc.). |
| `--api-key` | `login` | Store an API key (default when no method flag is passed). |
| `--key <value>` | `login` | Provide the API key inline instead of prompting. |
| `--oauth` | `login` | Run OAuth / subscription sign-in for a supported provider. |
| `--device`, `--headless` | `login` | Force headless device-code or code-paste OAuth flow (auto-selected over SSH, CI, and containers). |
| `--browser` | `login` | Force browser loopback PKCE S256 flow. |
| `--enterprise-url <url>` | `login` | GitHub Enterprise Server host/URL for `--github-copilot` (overrides `GH_HOST`). |
| `--client-id <id>` | `login` | Override the public OAuth client ID (also read from `OMEGA_OAUTH_<VENDOR>_CLIENT_ID`). |
| `--accept-subscription-terms` | `login` | Acknowledge the selected vendor's subscription/OAuth terms non-interactively. |
| `--reuse` | `login` | Anthropic: check local `claude` binary route. OpenAI: import local Codex login read-only. |
| `--yes` | `login`, `logout` | Confirm replacement/removal prompts non-interactively. Does **not** bypass vendor subscription terms (use `--accept-subscription-terms`). |
| `--json` | `status` | Output structured JSON status without secrets. |
| `--json` | `list`, `providers`, `switch`, `remove`, `refresh` | Output structured JSON without secrets. |
| `--claude-token` | `logout` | Remove only a stored Anthropic OAuth token (never an API key). |
| `-h`, `--help` | all | Print help and exit `0`. |

## Examples

<!-- verified-by: packages/cli/src/connect/oauth-providers.test.ts -->
```bash
# Inspect all configured backends without printing secrets
omega auth status
omega auth status --json

# OAuth sign-in for each supported provider
omega auth login --openai --oauth
omega auth login --github-copilot --oauth
omega auth login --github-copilot --oauth --enterprise-url https://github.acme.example
omega auth login --xai --oauth --client-id <your-xai-client-id>
omega auth login --google --oauth --client-id <your-google-client-id>
omega auth login --openrouter --oauth

# Headless CI / SSH login with explicit terms acknowledgment
omega auth login --openai --oauth --device --accept-subscription-terms

# Unsupported OAuth vendor (exits 2, no ChatGPT notice)
omega auth login --groq --oauth

# Multi-provider keyring (~/.omega/auth.json)
omega auth list
omega auth switch openrouter
omega auth refresh github-copilot --json
omega auth remove google

# Remove a stored credential
omega auth logout openai
omega auth logout --github-copilot
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Operation succeeded. |
| `1` | Refused without terms acknowledgment, unreadable/loose-permission credential store, missing key in non-interactive mode, cancelled flow, or OAuth/token error. |
| `2` | Usage error: unknown subcommand option, unknown vendor, invalid `--enterprise-url`, or `--oauth` requested for a vendor without OAuth support. |
