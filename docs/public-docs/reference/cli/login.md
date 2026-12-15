# omega login
<!-- page: type=reference status=ready applies-to=cli -->

`omega login` connects a model vendor or the Future AGI AI Gateway to Omega. Credentials for model vendors are stored with mode `0600` in `~/.omega/connect.json` (or `$OMEGA_HOME/connect.json`) and are never printed in plain text. For the lower-level credential management subcommands (`login`, `status`, `logout`), see [`omega auth`](auth.md). For guided walkthroughs and provider tables, see [Set up and log in](../../chat/setup-and-login.md).

## Synopsis

<!-- verified-by: packages/cli/src/connect/oauth-providers.test.ts -->
```text
omega login
omega login <vendor> --api-key [--key <value>] [--yes]
omega login <vendor> --oauth [--device | --headless | --browser] [--enterprise-url <url>] [--client-id <id>] [--accept-subscription-terms]
omega login claude [--key <value>] [--yes]
omega login --reuse
omega login --pair [--timeout <seconds>]
omega login --api-key <key> [--gateway-url <url>]
omega login --device
omega login --provider <id> [--api-key <key> | --token <token> | --oauth | --pkce | --device] [--client-id <id>] [--scopes <list>] [--account <label>] [--base-url <url>] [--json]
omega login --help
```

`<vendor>` may be passed as a positional argument (`omega login openai --oauth`) or as a flag (`omega login --openai --oauth`). Vendor aliases such as `claude` (`anthropic`), `gpt`/`codex` (`openai`), `gemini` (`google`), `grok` (`xai`), and `copilot`/`github` (`github-copilot`) are accepted everywhere a vendor name is accepted.

## Modes

### Interactive picker (`omega login`)

With no arguments in a terminal, `omega login` prints a three-choice picker:

1. **Claude subscription (Claude Code)** — verifies that `claude` is installed on `PATH` and prints the code-worker command (`omega code-worker chat --provider claude-code`). Reads no credentials and stores nothing.
2. **Anthropic API key** — opens the Anthropic Console API-keys page (`https://platform.claude.com/settings/keys`) and prompts (masked) for the key you create.
3. **OpenAI API key** — prompts (masked) for an OpenAI API key.

Without a terminal, `omega login` with no arguments prints help and exits `0`.

### API key (`omega login <vendor> --api-key`)

Stores an API key for any supported cloud vendor (34 vendors including `anthropic`, `openai`, `google`, `groq`, `openrouter`, `xai`, `github-copilot`, `deepseek`, `mistral`, `qwen`, `moonshot`, `zai`, `nvidia`, `together`, `fireworks`, `cerebras`, `perplexity`, and more; local `ollama` and `lmstudio` servers require no key).

- Without `--key`, Omega prompts interactively with masked input so the key stays out of shell history.
- With `--key <value>`, Omega stores the key non-interactively and validates that the backend resolves without making a network call.

### Subscription and OAuth sign-in (`omega login <vendor> --oauth`)

Runs an OAuth 2.0 flow through `CONNECT_OAUTH_PROVIDERS` for the six supported OAuth vendors:

| Vendor | Plan / program | Default desktop flow | Headless / SSH / CI flow | Stored credential |
| --- | --- | --- | --- | --- |
| `anthropic` | Claude Pro / Max (Anthropic) | Browser loopback PKCE S256 (`claude.ai/oauth/authorize`) | Manual PKCE `code#state` paste (`console.anthropic.com/v1/oauth/token`) | `oauth` token + auto-refresh |
| `openai` | Sign in with ChatGPT (Plus / Pro) | Browser loopback PKCE S256 (`localhost:1455/auth/callback`) | Device-code OAuth (RFC 8628) | `oauth` token + auto-refresh |
| `github-copilot` | GitHub Copilot (GitHub.com & GHE) | Device OAuth (`github.com/login/device`) | Device OAuth (`github.com/login/device`) | `oauth` token + auto-refresh |
| `xai` | SuperGrok / X Premium | Device-code OAuth (`accounts.x.ai`) | Device-code OAuth (`accounts.x.ai`) | `oauth` token + auto-refresh |
| `google` | Google Gemini AI Ultra (**pilot**) | Browser loopback PKCE S256 (`accounts.google.com`) | Device-code OAuth (`oauth2.googleapis.com/device/code`) | `oauth` token + auto-refresh |
| `openrouter` | OpenRouter OAuth PKCE | Browser loopback PKCE S256 (`openrouter.ai/auth`) | Manual PKCE code-paste | User-owned `apiKey` (exchanged at `openrouter.ai/api/v1/auth/keys`) |

Before starting OAuth, Omega validates that `<vendor>` is supported. For any vendor without OAuth support (for example `omega login groq --oauth`), Omega refuses immediately with exit code `2` and prints:

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
OAuth sign-in isn't available for groq; use `omega login groq --api-key`.
```

No other vendor's terms notice is ever shown.

### Anthropic Console (`omega login claude`)

With no method flag, `omega login claude` (or `omega login anthropic`) opens `https://platform.claude.com/settings/keys` in your browser and stores the metered API key you paste. To sign in with a Claude Pro or Max subscription via OAuth PKCE, run `omega login anthropic --oauth` (or `omega login claude --oauth`). You can also use a metered API key or local Claude Code (`omega login --reuse`).

### Claude Code binary route (`omega login --reuse`)

Checks that your own `claude` binary is on `PATH` and prints the `omega code-worker chat --provider claude-code` invocation. Omega reads no Claude Code credentials and writes nothing to disk.

### Headless pairing (`omega login --pair`)

Pairs a headless machine (SSH/CI) by creating a pairing code approved from another Omega install sharing `$OMEGA_HOME` (or a configured `OMEGA_PAIR_URL_BASE`).

### Future AGI AI Gateway (`omega login --api-key <key> [--gateway-url <url>]`)

Signs in to the Future AGI AI Gateway and stores the gateway session in `~/.omega/auth.json` (mode `0600`), giving one-key access to 39 frontier models.

`omega login --device` with no vendor and no `--oauth` runs the Future AGI AI Gateway device login. When a vendor is named or `--oauth` is passed (`omega login openai --oauth --device`), `--device` selects that vendor's device-code OAuth flow instead.

### Multi-provider login (`omega login --provider <id>`)

`--provider <id>` stores a credential in the multi-provider keyring `~/.omega/auth.json` (mode `0600`), which [`omega auth list|switch|remove|refresh`](auth.md#multi-provider-keyring-list-providers-switch-remove-refresh) manages. Provider IDs: `future-agi`, `openai`, `anthropic`, `google`, `github-copilot`, `openrouter`, `custom`.

| Flag | Value | Description |
| --- | --- | --- |
| `--provider <id>` | provider ID | Required. Selects the provider. An unknown ID exits `1`. |
| `--api-key <key>`, `--key <key>` | string | Store an API key. Without a key, method flag or `--oauth`/`--device`, the provider's API-key environment variable is used. |
| `--token <token>` | string | Store a bearer token. |
| `--oauth`, `--pkce` | none | OAuth 2.0 PKCE flow. Requires a client ID (`--client-id` or `OMEGA_OAUTH_<PROVIDER>_CLIENT_ID`). |
| `--device` | none | OAuth 2.0 device flow. For `future-agi` without `--client-id`, runs the Gateway device login. |
| `--client-id <id>` | string | Public OAuth client ID. Never pass a client secret. |
| `--scopes <list>` | comma- or space-separated | Override the provider's default OAuth scopes. |
| `--authorize-url`, `--token-url`, `--device-url` | URL | Override OAuth endpoints (also `OMEGA_OAUTH_<PROVIDER>_AUTHORIZE_URL`, `_TOKEN_URL`, `_DEVICE_URL`). |
| `--base-url <url>`, `--gateway-url <url>` | URL | Custom API or gateway base URL. |
| `--account <label>` | string | Optional label for the stored account. |
| `--json` | none | Machine-readable output; errors print `{"ok": false, "error": ...}`. |

## Flags

| Flag | Value | Description |
| --- | --- | --- |
| `--api-key` | optional (`<key>` for Gateway) | Store a vendor API key in `~/.omega/connect.json`, or sign in to Future AGI AI Gateway when combined with a gateway key and `--gateway-url`. |
| `--key <value>` | string | Provide the vendor API key inline for non-interactive scripts instead of using the masked prompt. |
| `--oauth` | none | Run OAuth / subscription sign-in for a supported vendor (`anthropic`, `openai`, `github-copilot`, `xai`, `google`, `openrouter`). Exits `2` for unsupported vendors. |
| `--device`, `--headless` | none | Force the headless OAuth variant (RFC 8628 device-code flow or manual PKCE code-paste) even on a desktop machine. Auto-selected over SSH, in CI, and in containers. |
| `--browser` | none | Force the browser loopback PKCE S256 flow. |
| `--enterprise-url <url>` | URL or host | GitHub Enterprise Server host for `github-copilot` (for example `https://github.acme.example`). Also read from `GH_HOST`. |
| `--client-id <id>` | string | Override the public OAuth client ID (also overridable via `OMEGA_OAUTH_<VENDOR>_CLIENT_ID`). Never pass a client secret. |
| `--accept-subscription-terms` | none | Explicitly acknowledge the selected vendor's subscription/OAuth terms non-interactively (for CI or scripts). Recorded per vendor in `~/.omega/connect.json`. |
| `--yes` | none | Non-interactive confirmation for destructive or replacement prompts (such as replacing a credential). **`--yes` alone does NOT accept vendor subscription terms** — pass `--accept-subscription-terms` explicitly so vendor data/terms notices are never bypassed silently. |
| `--reuse` | none | For `anthropic` (default): inspect the local Claude Code (`claude`) binary route. For `openai`: import a local Codex login read-only (terms-gated). |
| `--pair` | none | Run headless pairing across installs sharing `$OMEGA_HOME`. |
| `--gateway-url <url>` | URL | Future AGI AI Gateway base URL when logging in with a gateway key. |
| `--pkce` | none | Alias for `--oauth` (OAuth 2.0 PKCE). |
| `--account <label>` | string | Optional human-readable account label stored alongside the provider credential. |
| `--scopes <list>` | string | Override the default OAuth scopes requested during `--oauth` / `--device` login. |
| `-h`, `--help` | none | Print usage help and exit `0`. |

## Headless, SSH, CI, and container behavior

When running over SSH (`SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY`), in CI (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`, `JENKINS_URL`), in a container (`container`, `KUBERNETES_SERVICE_HOST`, `DOCKER_CONTAINER`, `CODESPACES`, `REMOTE_CONTAINERS`, `/.dockerenv`, `/run/.containerenv`), or on Linux without `DISPLAY`/`WAYLAND_DISPLAY`, `omega login <vendor> --oauth` automatically defaults to the vendor's headless flow:

- **Device-code flow (`openai`, `github-copilot`, `xai`, `google`):** prints a verification URL and one-time user code, then polls the token endpoint until approval completes.
- **Manual code-paste PKCE flow (`openrouter`):** prints the S256 authorize URL to open in any browser, then prompts for the pasted authorization code (accepting a bare code or the full redirect URL) and validates CSRF `state`.

## Examples

<!-- verified-by: packages/cli/src/connect/oauth-providers.test.ts -->
```bash
# Store an API key interactively (masked prompt)
omega login anthropic --api-key

# Store an API key non-interactively in CI
omega login openrouter --api-key --key "$OPENROUTER_API_KEY"

# Sign in with ChatGPT (OpenAI) via browser PKCE
omega login openai --oauth

# Sign in with ChatGPT over SSH / CI non-interactively (device-code flow)
omega login openai --oauth --device --accept-subscription-terms

# Sign in with GitHub Copilot on GitHub Enterprise Server
omega login github-copilot --oauth --enterprise-url https://github.acme.example

# Sign in with xAI SuperGrok / X Premium (device-code OAuth; needs your own registered xAI OAuth client)
omega login xai --oauth --client-id <your-xai-client-id>

# Sign in with Google Gemini AI Ultra (pilot; needs your own registered Google OAuth client; review Unpaid Services Terms notice)
omega login google --oauth --client-id <your-google-client-id>

# Sign in with OpenRouter OAuth PKCE (creates and stores a user-owned API key)
omega login openrouter --oauth

# Multi-provider keyring login
omega login --provider openrouter --api-key "$OPENROUTER_API_KEY" --account work
omega login --provider github-copilot --device --client-id "$COPILOT_CLIENT_ID" --json

# Future AGI AI Gateway device login
omega login --device

# Sign in to Future AGI AI Gateway
omega login --api-key "$OMEGA_GATEWAY_KEY" --gateway-url https://gateway.futureagi.com
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Credential stored (or help / `--reuse` check succeeded). |
| `1` | Login cancelled, terms declined or missing in non-interactive mode, empty key, or OAuth/network error. |
| `2` | Usage error: unknown flag, unknown vendor, invalid `--enterprise-url`, or `--oauth` requested for a vendor that does not support OAuth. |
