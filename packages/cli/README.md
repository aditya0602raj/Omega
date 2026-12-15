# `@future-agi/omega`

The open-source CLI, interactive terminal chat (TUI), and local Studio server for Omega — a TypeScript framework for long-running, proactive agent teams.

Requires Node.js >= 22.18.0.

## Install

```bash
npm i -g @future-agi/omega
omega --version
```

Or run without installing globally:

```bash
npx @future-agi/omega --version
```

## Quickstart

Try the CLI offline with the built-in `echo` backend (no API key required):

```bash
echo "hello there" | omega chat --backend echo --json
```

Connect a model provider and launch interactive terminal chat:

```bash
omega setup
omega chat
```

## Verify & common commands

```bash
omega --version                # print CLI version
omega help                     # short help
omega help --all               # every public command family
omega doctor                   # check Node, credentials, config, and host sandbox
omega doctor sandbox           # detailed host sandbox isolation report
omega init my-agent            # scaffold a new Omega project
omega dev                      # launch local Omega Studio in your browser
omega serve --token-file tok --create-token-file
omega validate --spec omega.agent.json
omega eval --spec omega.agent.json --suite omega.eval.json
omega update                   # check for CLI updates
```

## Interactive chat slash commands

Inside `omega chat`, use `/help`, `/model`, `/status`, `/doctor`, `/diff`, `/undo`, `/clear`, `/sessions`, `/mcp`, `/sandbox`, `/setup`, `/compact`, and `/exit`. Welcome tips shown in the TUI are generated from the command registry.

## Local Studio authentication

Outside a terminal, or with `--no-open`, a successful start prints a link to open, such as `http://127.0.0.1:<port>/#t=<key>` (the host follows `--host`). The key is this project's: one 256-bit token kept in `.omega/studio.key` (readable only by you), so a link carrying that key keeps working when `omega dev` starts again on the same host and port with the key unchanged; `omega dev --new-key` replaces it and older links stop working. When the output is not a terminal and a page may frame Studio (below), the local link is printed with a literal `<key>` in place of the key, and only the `Open in Future AGI` link carries it. `--token-file <path>` also writes it to a new file readable only by you, removed when `omega dev` stops; a symbolic link is refused, and a start whose token file cannot be written ends with exit 1. The page takes it out of the address bar and sends it as `Authorization: Bearer <key>`; Studio sets no cookie and reads no key from a URL. Except for `OPTIONS` and `GET`/`HEAD` of `/studio/v1/openapi.json`, API requests without it get `401`; a request whose `Host` is not an accepted loopback host gets `403` first, as does an `Origin` that is neither same-origin nor an `--allow-origin` page, except for a permitted framing origin's private-network `GET`/`HEAD` preflight for a public path with no requested headers. Studio refuses a non-loopback `--host`; use SSH port forwarding to reach it from another machine.

## Documentation

- [Omega documentation](https://docs.futureagi.com/docs/omega/overview)
- [Installation guide](https://docs.futureagi.com/docs/omega/get-started/installation)
- [CLI reference](https://docs.futureagi.com/docs/omega/reference/cli)
- [Cookbook](https://github.com/future-agi/omega/tree/main/examples/cookbook)
- [GitHub repository](https://github.com/future-agi/omega)
