# Cheatsheet
<!-- page: type=reference status=ready applies-to=cli -->

The most-used `omega` CLI commands, interactive chat slash commands, and SDK entry points on one screen.

## Install and first run

| Goal | Command |
| --- | --- |
| Install the CLI globally (Node.js `>=22.18.0`) | `npm i -g @future-agi/omega` |
| Install the TypeScript runtime and SDK | `npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory` |
| Install the Python server client | `pip install omega-client` |
| Guided provider and model setup | `omega setup` |
| Launch interactive terminal chat | `omega chat` |
| Check environment, credentials, and host sandbox | `omega doctor` (or `omega doctor sandbox`) |
| Run a keyless JSON chat turn in CI | `echo "hello" | omega chat --backend echo --json` |

## Build, evaluate, and serve

| Goal | Command |
| --- | --- |
| Scaffold a TypeScript agent project | `omega init my-agent` |
| Scaffold a Python LangGraph starter | `omega init my-graph --template langgraph-python` |
| Validate an agent spec or release contract | `omega validate --spec omega.agent.json` / `omega contract --spec omega.agent.json --policy release` |
| Run an evaluation suite as a CI gate | `omega eval --spec omega.agent.json --suite omega.eval.json --fail-on-regression` |
| Launch local visual Studio | `omega dev` |
| Start the authenticated HTTP server (`/studio/v1`) | `omega serve --project ./my-agent --token-file ./serve-token --create-token-file` |
| Manage MCP connectors | `omega mcp add <id> <cmd...>` / `omega mcp list` / `omega mcp test <id>` |
| Inspect or erase memory records | `omega memory list` / `omega memory erase --user <id>` |

## Interactive `omega chat` slash commands

| Command | Effect |
| --- | --- |
| `/help` | List available slash commands |
| `/model` | Switch provider or model for the session |
| `/doctor` | Run health and host sandbox checks inside chat |
| `/sandbox` | Inspect active filesystem and network isolation |
| `/mcp` | List or inspect connected MCP servers |
| `/diff`, `/undo` | Inspect or roll back file edits from the last turn |
| `/sessions`, `/compact`, `/clear` | Resume sessions, compact context, or clear history |

## TypeScript and Python SDK entry points

| Surface | Key exports |
| --- | --- |
| Single agent & runtime (`@future-agi/omega-core`) | `agent`, `tool`, `runAgent`, `createOmega`, `createProviderFromModel` |
| Multi-agent teams & workflows (`@future-agi/omega-core`) | `defineCrew`, `defineWorkflow`, `entrypoint`, `task`, `DurableRunController`, `DurableRunWorker` |
| Persistent memory (`@future-agi/omega-core` / `@future-agi/omega-memory`) | `FileMemoryStore`, `SqliteVectorMemoryStore`, `createMemoryEventLog` |
| OSS connectors & Virtual MCP router (`@future-agi/omega-core/connector-catalog`) | `EnterpriseConnectorRegistry`, `DynamicToolRouter`, `VirtualMcpSession`, `TenantAuthVault` |
| Python HTTP client (`omega-client`) | `connect(url, token)`, `get_sync_client(...)`, `get_client(...)`, `client.threads`, `client.runs`, `client.interrupts` |

See also: [CLI reference](cli.md) · [SDK API reference](sdk-api.md) · [Exit codes](exit-codes.md) · [Connect from Python](../deploy/connect-from-python.md).
