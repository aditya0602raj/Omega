# Omega Architecture

Omega is split into a public framework repository, `omega`, and a private product
repository that builds the hosted Future AGI product. The split follows ownership and dependency direction,
not whether a module happens to be written in TypeScript or shipped in the same
user workflow.

## System Shape

```text
                            omega

  SDKs / schemas / examples / public client contracts
                         |
  CLI / TUI --- runtime --- harnesses / evals / benchmarks
                         |
      Organs / Society / self-improvement / workflows / evidence
                         |
              providers and adapters

                         ^
                         | package or declared protocol dependency only
                         |
                   private product repository

  Console / product site / desktop app
  managed server / control plane / billing / auth / org operations
  deployment / proprietary hosted implementations
```

## Public Runtime

The runtime provides portable agent execution, tools, memory, workflows,
evaluation, traces, receipts, and policy primitives. Organs (built-in capabilities
that run around the agent loop) and Society provide the public coordination model
for agent groups. Self-improvement tooling provides public primitives
for proposing, evaluating, reviewing, and recording improvements; it does not
turn an evaluation artifact into a claim that an improvement is safe or deployed.

Harnesses and benchmarks belong in `omega` so users can inspect and reproduce
their setup. Their presence is not a performance or benchmark-completion claim.
Provider packages belong here when they implement a generally usable adapter or
contract without embedding managed credentials, tenancy logic, or proprietary
hosted behavior.

The CLI and TUI are local developer tools. They may use public contracts and
configured providers, but must remain usable for supported local workflows
without a private service checkout.

## Private Product

The private product repository assembles the framework into the hosted Future AGI
product. It owns the Console, the product site, the desktop app, the managed server and control
plane, billing, authentication, organization operations, deployment, and
proprietary hosted implementations. These components may consume public runtime
packages and public client contracts, but their source and operating procedures
are not a dependency of the framework.

## Dependency Rule

The dependency graph is one way:

```text
private product --> omega
omega           -/-> private product
```

The rule applies to production dependencies, development dependencies, source
imports, generated clients, tests, examples, fixtures, build scripts, and package
metadata. The private repository consumes published versions, a pinned source revision, or a
local package-manager link of `omega`. `omega` does not use relative paths to a
sibling private checkout and does not require private test fixtures to pass.

A shared behavior belongs in `omega` only when it can be specified, tested, and
used without private product code. Otherwise it belongs in the private repository. A stable
wire contract can be public even when the service implementation is private.

## Repository map

Every workspace package lives in `packages/`. The in-tree names are `@omega/*`
and stay internal; the published CLI is `@future-agi/omega` (see
`release/distribution.json`). Per-package reference pages are in
[docs/public-docs/reference/packages/](docs/public-docs/reference/packages/),
the core SDK reference is in
[docs/public-docs/reference/core/](docs/public-docs/reference/core/), and the
CLI reference is in [docs/public-docs/reference/cli/](docs/public-docs/reference/cli/).

### Package dependency graph

Only dependencies between workspace packages are shown (from each
`package.json`). `@omega/memory` is the base; `@omega/core` builds on it and
almost everything else builds on `@omega/core`.

```text
memory
  └─ core ──┬─ sdk ............................ (+ studio-protocol)
            ├─ langchain-adapter ............... (+ memory)
            ├─ studio-protocol ─┬─ studio-adapter-bridge
            │                   └─ studio-adapter-omega-agents (+ agent-harness)
            ├─ studio .......................... (+ studio-protocol, studio-adapter-*, studio-ui)
            ├─ agent-server .................... (+ studio, studio-protocol, studio-adapter-bridge, gateway)
            ├─ agent-harness ................... (+ bench, browser-tools-provider)
            ├─ bench, browser-tools-provider, computer-use-provider,
            │  sandbox-hosted-provider, code-worker-adapter
            ├─ model-provider-adapter ─┬─ model-chat-provider
            │                          └─ model-response-provider
            ├─ realtime-adapter ─ realtime-room-provider ─┬─ realtime-telephony-provider
            │                                              └─ realtime-web-provider
            ├─ robotics-adapter ─ robotics-ros2-provider
            └─ workflow-runtime-adapter ─ workflow-local-provider ─ workflow-graph-provider

cli  depends on core, memory, agent-harness, agent-server, bench, browser-tools-provider,
     code-worker-adapter, gateway, hub, managed-client, model-provider-adapter,
     sandbox-hosted-provider and studio

no workspace dependencies: memory, gateway, hub, managed-client, studio-ui, bridge-runtime-node
```

### Packages

Start reading at the entry file; each package's `README.md` has its own guide.

| Package (`packages/…`) | What it is | Depends on (workspace) | Start at |
| --- | --- | --- | --- |
| `agent-harness` | Configurable agent profiles and benchmark runners (`omega-agents`, `agent-harness` bins) | core, bench, browser-tools-provider | `src/index.ts` |
| `agent-server` | The production agent server behind `omega serve`, and the project bundle, local Docker and control-plane deploy behind `omega deploy` | core, gateway, studio, studio-protocol, studio-adapter-bridge | `src/index.ts` |
| `bench` | Benchmark harnesses (Terminal-Bench style tasks, memory and orchestration evals) | core | `src/index.ts` |
| `bridge-runtime-node` | Trusted Node adapters and callables over the `omega-bridge/1` protocol | none | `src/registry.mjs` |
| `browser-tools-provider` | Playwright-backed browser and computer-use tools | core | `src/index.ts` |
| `cli` | The `omega` command: CLI and TUI | see the graph above | `src/index.ts`, then `src/cli-main.ts` |
| `code-worker-adapter` | Product-neutral code worker adapter and admission kit for delegated work | core | `src/index.ts` |
| `computer-use-provider` | Computer use on a sandboxed Linux desktop in Docker, with per-action approvals | core | `src/index.ts` |
| `core` | The core SDK and runtime: agent loop, tools, workflows, Organs, Society, evaluation, traces, receipts, policy | memory | `src/index.ts`, then `src/runtime.ts` |
| `gateway` | Messaging gateway library: platform adapters (Telegram, Slack, WhatsApp), signed webhooks, pairing | none | `src/index.ts` |
| `hub` | The Omega Hub entry format (`omega-hub/v1`): schema, validator, catalog builder, asciicast tools | none | `src/index.mjs` |
| `langchain-adapter` | Use LangChain's tool catalog as Omega tools | core, memory | `src/index.ts` |
| `managed-client` | Internal, unpublished typed HTTP client for a hosted Omega server, used by the managed terminal UI | none | `src/index.ts` |
| `memory` | The memory system: stores and connectors, governed event log, write guards, recall | none | `src/index.ts`, then `src/stores/memory.ts` |
| `model-chat-provider` | Chat-style model provider | core, model-provider-adapter | `src/index.ts` |
| `model-provider-adapter` | Provider-neutral model adapter helpers and conformance kit | core | `src/index.ts` |
| `model-response-provider` | Structured-response model provider | core, model-provider-adapter | `src/index.ts` |
| `realtime-adapter` | Vendor-neutral realtime adapter helpers and provider kit | core | `src/index.ts` |
| `realtime-room-provider` | Room-style realtime provider | core, realtime-adapter | `src/index.ts` |
| `realtime-telephony-provider` | Telephony realtime provider | core, realtime-adapter, realtime-room-provider | `src/index.ts` |
| `realtime-web-provider` | Browser and WebRTC realtime provider | core, realtime-adapter, realtime-room-provider | `src/index.ts` |
| `robotics-adapter` | Vendor-neutral robotics adapter helpers and provider kit | core | `src/index.ts` |
| `robotics-ros2-provider` | ROS2 robotics provider | core, robotics-adapter | `src/index.ts` |
| `sandbox-hosted-provider` | Hosted sandbox providers (Daytona, E2B) over each service's REST API | core | `src/index.ts` |
| `sdk` | The stable public API: the main `@omega/core` functions for building governed agents | core, studio-protocol | `src/index.ts` |
| `studio` | Local-first headless Studio: workflow graph and run server | core, studio-protocol, studio-adapter-bridge, studio-adapter-omega-agents, studio-ui | `src/index.ts` |
| `studio-adapter-bridge` | Studio entries for agents that run in their own process and speak `omega-bridge/1` | core, studio-protocol | `src/index.ts` |
| `studio-adapter-omega-agents` | Omega Agents adapter for local Studio execution and observation | core, agent-harness, studio-protocol | `src/index.ts` |
| `studio-protocol` | Versioned Studio protocol DTOs and validation | core | `src/index.ts` |
| `studio-ui` | The local Studio page: a React canvas bundled into the static assets `omega dev` serves | none | `src/index.ts` |
| `workflow-graph-provider` | Graph workflow runtime provider for `AgentWorkflow` | core, workflow-runtime-adapter, workflow-local-provider | `src/index.ts` |
| `workflow-local-provider` | Local workflow runtime provider | core, workflow-runtime-adapter | `src/index.ts` |
| `workflow-runtime-adapter` | Provider-neutral workflow runtime adapter helpers and provider kit | core | `src/index.ts` |

### Top-level folders

| Folder | What it holds |
| --- | --- |
| `.changeset/` | Pending changesets: one note per unreleased change, collected into `CHANGELOG.md` at release |
| `.claude-plugin/` | Plugin and marketplace manifests that install Omega's agent skills (`skills/`) and the omega-docs MCP server into a coding agent |
| `.githooks/` | The repository's git hooks (`pre-commit`) |
| `.github/` | CI workflows and their policy, issue, discussion and pull request templates, Dependabot |
| `api-reports/` | API Extractor reports of every public entry point, one folder per package; a change to a public API shows up here |
| `bench/` | Benchmark catalog and runner (`pnpm bench`), harness sources and paper tables |
| `docker/` | Dockerfiles for the agent server, sandbox, Studio, the computer-use desktop and browser takeover |
| `docs/` | All documentation: the public docs site (`docs/public-docs/`), the developer guide, memory docs, ADRs and the [open-core boundary](docs/OPEN-CORE-BOUNDARY.md) |
| `examples/` | Runnable examples; start with the [cookbook](examples/cookbook/README.md) |
| `experiments/` | The catalog of experiments run against Omega, with their policy and template |
| `fixtures/` | Shared test fixtures that are whole projects (for example a Claude Agent SDK TypeScript agent) |
| `hub/` | Omega Hub entries: apps, agents, skills and workflows anyone can copy and run (format in `packages/hub`) |
| `integrations/` | Editor and harness integrations: ACP (Zed, JetBrains, Neovim, Emacs), Harbor, VS Code |
| `packages/` | Every workspace package (table above) |
| `packaging/` | Distribution packaging, such as the Homebrew formula template |
| `release/` | Release data: published coordinates (`distribution.json`), version policy, export stability, support matrix |
| `rsi/` | The recursive self-improvement module; its code lives here, its docs in `docs/` |
| `schemas/` | JSON Schemas for the agent spec, agent interaction protocol, proof receipts and runtime adapters |
| `scripts/` | Repository checks and build scripts that `pnpm verify` and CI run (boundary, hygiene, contract drift, docs checks) |
| `sdks/` | SDKs outside the TypeScript workspace (Python); the TypeScript SDK is `packages/sdk` |
| `skills/` | Agent skills shipped with Omega (Omega core, integration authoring, migration guides from other frameworks) |
| `tools/` | Maintainer tooling: the API Extractor setup behind `api-reports/` and the Final 50 benchmark release gate (task selection, freeze, validation) |

### Find the right package

| To change… | Look in |
| --- | --- |
| A CLI command or flag (`omega …`) | `packages/cli/src/` (one `*-command.ts` per command family; `cli-main.ts` wires them) |
| The agent loop, tools, workflows, Organs, Society, receipts or policy | `packages/core/src/` |
| Memory storage, recall or write guards | `packages/memory/src/` |
| The stable API agent authors import | `packages/sdk/src/` (and its API report in `api-reports/sdk/`) |
| `omega serve` or `omega deploy` | `packages/agent-server/src/` |
| Studio (`omega dev`) | `packages/studio/` (server), `packages/studio-ui/` (page), `packages/studio-protocol/` (wire format) |
| A model, realtime, robotics, workflow or sandbox provider | the matching `*-adapter` package for the contract, the `*-provider` package for an implementation |
| Messaging platforms (Telegram, Slack, WhatsApp) | `packages/gateway/src/` |
| Benchmarks or harnesses | `bench/`, `packages/bench/`, `packages/agent-harness/` |
| Hub entries | `hub/` (entries), `packages/hub/` (format and validator) |
| User documentation | `docs/public-docs/` |

Four core files are very large: `packages/memory/src/stores/memory.ts`,
`packages/core/src/releases.ts`, `packages/core/src/runtime.ts` and
`packages/cli/src/cli-main.ts` are each more than 10,000 lines. Search them by
symbol rather than reading top to bottom; each is a candidate for splitting
into smaller modules.

## Change Boundaries

- Add public runtime behavior, portable schemas, provider adapters, examples, and
  local tooling to `omega`.
- Add hosted operations, identity, commercial flows, proprietary UX, deployment,
  and managed implementation details to the private repository.
- Put shared messages, schemas, and client interfaces in `omega`; do not copy
  private server implementation into the public repository to avoid duplication.
- Treat a cross-repository contract change as an integration change: version it,
  test both sides, document rollout and rollback, and avoid source-tree coupling.

The detailed ownership and compatibility policy is in
[docs/OPEN-CORE-BOUNDARY.md](docs/OPEN-CORE-BOUNDARY.md).

## Repository Layout

| Directory | Purpose |
| --- | --- |
| `packages/` | All 33 TypeScript workspace packages (runtime, memory, CLI, Studio, harnesses, providers, adapters) |
| `sdks/` | Non-Node SDKs (including the zero-dependency Python client `sdks/python/omega_client`) |
| `integrations/` | Editor and protocol integrations (`integrations/vscode` extension and `integrations/acp` stdio server) |
| `hub/` | Community and maintainer Omega Hub entries (`omega-hub/v1`), manifests, and recorded demos |
| `examples/` | Runnable examples: `examples/cookbook/` (keyless recipes), `examples/docs/` (doc snippets), `examples/demos/` (self-improvement & memory journeys), `examples/journeys/`, `examples/omega-agents/` |
| `docs/` | Public documentation (`docs/public-docs/`), architecture/boundary references, memory docs, and maintainer policies |
| `bench/` | Benchmark acquisition, staging, evaluation wrapper (`bench/bench.py`), and harnesses (`bench/harnesses/`) |
| `docker/` | Dockerfiles and runtime container assets (`docker-compose.yml` at repo root) |
| `packaging/` | Packaging recipes (Homebrew formula templates, standalone bundle installers) |
| `release/` | Public distribution manifest (`release/distribution.json`), export stability ledger (`release/export-stability.json`), and version policy (`release/version-policy.json`) |
| `api-reports/` | Committed API Extractor `.api.md` reports for every published entry point (verified by `pnpm check:api-reports`) |
| `schemas/` | Public JSON Schemas for agent specs, bundles, protocols, and manifests |
| `scripts/` | Build, verification, docs, release, CI workflow-policy, and hygiene automation |
| `skills/` | Reusable Agent Skills (`SKILL.md` packs for Omega core and framework migrations) |
| `rsi/` | Recursive self-improvement runtime components and tests |
| `experiments/` | Exploratory scripts and non-production prototypes |
| `fixtures/` | Shared recorded fixtures used across keyless tests |
| `tools/` | Auxiliary tooling lockfiles (including `tools/api-extractor` for API report generation) |

## Workspace Package Map (`packages/*`)

All 33 workspace packages under `packages/`, grouped by architectural layer:

### Core Runtime, Memory & Public SDK

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/memory` | `@omega/memory` | Standalone governed memory engine: stores, event log, write guards, recall/ranking, temporal envelopes, ingest pipelines, ontology/graph recall, dreaming, external backend drivers, conformance kit | *(none)* |
| `packages/core` | `@omega/core` | Core runtime: agent loop, model providers, tools, MCP, durable workflows, organs, societies, evals, guardrails, tracing, self-improvement primitives | `@omega/memory` |
| `packages/sdk` | `@omega/sdk` | Stable public SDK facade re-exporting the curated `@omega/core` API | `@omega/core`, `@omega/studio-protocol` |
| `packages/bridge-runtime-node` | `@omega/bridge-runtime-node` | Trusted Node adapters and explicit callables over `omega-bridge/1` | *(none)* |
| `packages/managed-client` | `@omega/managed-client` | Typed HTTP client for hosted Omega servers (unpublished workspace helper) | *(none)* |

### CLI, TUI, Local Server & Studio

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/cli` | `@omega/cli` | `omega` CLI & interactive TrueColor TUI (`omega chat`, `omega run`, `omega serve`, `omega dev`, `omega deploy`, `omega hub`, `omega init`, `omega doctor`) | `@omega/agent-harness`, `@omega/agent-server`, `@omega/bench`, `@omega/browser-tools-provider`, `@omega/code-worker-adapter`, `@omega/core`, `@omega/gateway`, `@omega/hub`, `@omega/managed-client`, `@omega/memory`, `@omega/model-provider-adapter`, `@omega/sandbox-hosted-provider`, `@omega/studio` |
| `packages/agent-server` | `@omega/agent-server` | Production HTTP agent server (`omega serve`), project bundle loading, local Docker & control-plane deploy (`omega deploy`) | `@omega/core`, `@omega/gateway`, `@omega/studio`, `@omega/studio-adapter-bridge`, `@omega/studio-protocol` |
| `packages/studio-protocol` | `@omega/studio-protocol` | Versioned local Studio DTOs, event contracts, and validation | `@omega/core` |
| `packages/studio` | `@omega/studio` | Local-first headless Studio workflow graph and run server | `@omega/core`, `@omega/studio-adapter-bridge`, `@omega/studio-adapter-omega-agents`, `@omega/studio-protocol`, `@omega/studio-ui` |
| `packages/studio-ui` | `@omega/studio-ui` | Local Studio React canvas bundled into static assets served by `omega dev` / `omega serve` | *(none)* |
| `packages/studio-adapter-bridge` | `@omega/studio-adapter-bridge` | Studio entries for external-process agents speaking `omega-bridge/1` (including Python ASGI) | `@omega/core`, `@omega/studio-protocol` |
| `packages/studio-adapter-omega-agents` | `@omega/studio-adapter-omega-agents` | Public-handle adapter connecting Omega Agents to local Studio | `@omega/agent-harness`, `@omega/core`, `@omega/studio-protocol` |
| `packages/gateway` | `@omega/gateway` | Messaging gateway adapters (Telegram, Slack, WhatsApp, signed echo), webhook registry, and pairing | *(none)* |

### Harnesses, Benchmarks & Hub

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/agent-harness` | `@omega/agent-harness` | Configurable agent profiles (`defineHarness`, `createHarnessAgent`) and benchmark runners | `@omega/bench`, `@omega/browser-tools-provider`, `@omega/core` |
| `packages/bench` | `@omega/bench` | Benchmark harnesses and keyless memory evaluation runners | `@omega/core` |
| `packages/hub` | `@omega/hub` | Zero-dependency ESM validator, catalog builder, schema, and asciicast helpers for `omega-hub/v1` | *(none)* |

### Model, Workflow & Ecosystem Adapters

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/model-provider-adapter` | `@omega/model-provider-adapter` | Provider-neutral model adapter helpers and conformance kit | `@omega/core` |
| `packages/model-chat-provider` | `@omega/model-chat-provider` | Concrete chat-style model provider adapter | `@omega/core`, `@omega/model-provider-adapter` |
| `packages/model-response-provider` | `@omega/model-response-provider` | Concrete structured-response model provider adapter | `@omega/core`, `@omega/model-provider-adapter` |
| `packages/workflow-runtime-adapter` | `@omega/workflow-runtime-adapter` | Provider-neutral workflow runtime adapter helpers | `@omega/core` |
| `packages/workflow-local-provider` | `@omega/workflow-local-provider` | Local workflow runtime provider adapter | `@omega/core`, `@omega/workflow-runtime-adapter` |
| `packages/workflow-graph-provider` | `@omega/workflow-graph-provider` | Graph workflow runtime provider adapter for `AgentWorkflow` | `@omega/core`, `@omega/workflow-local-provider`, `@omega/workflow-runtime-adapter` |
| `packages/code-worker-adapter` | `@omega/code-worker-adapter` | Product-neutral code-worker adapter helpers and admission kit | `@omega/core` |
| `packages/langchain-adapter` | `@omega/langchain-adapter` | Expose LangChain tools as Omega tools with an optional peer | `@omega/core`, `@omega/memory` |

### Browser, Sandbox, Realtime & Robotics Providers

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/browser-tools-provider` | `@omega/browser-tools-provider` | Playwright-backed browser tool provider | `@omega/core` |
| `packages/computer-use-provider` | `@omega/computer-use-provider` | Sandboxed Linux desktop computer-use provider in Docker | `@omega/core` |
| `packages/sandbox-hosted-provider` | `@omega/sandbox-hosted-provider` | Hosted sandbox providers (Daytona, E2B) over REST | `@omega/core` |
| `packages/realtime-adapter` | `@omega/realtime-adapter` | Vendor-neutral realtime adapter helpers | `@omega/core` |
| `packages/realtime-room-provider` | `@omega/realtime-room-provider` | Room-style realtime provider adapter | `@omega/core`, `@omega/realtime-adapter` |
| `packages/realtime-telephony-provider` | `@omega/realtime-telephony-provider` | Telephony realtime provider adapter | `@omega/core`, `@omega/realtime-adapter`, `@omega/realtime-room-provider` |
| `packages/realtime-web-provider` | `@omega/realtime-web-provider` | Browser/WebRTC realtime provider adapter | `@omega/core`, `@omega/realtime-adapter`, `@omega/realtime-room-provider` |
| `packages/robotics-adapter` | `@omega/robotics-adapter` | Vendor-neutral robotics transport adapter helpers | `@omega/core` |
| `packages/robotics-ros2-provider` | `@omega/robotics-ros2-provider` | ROS2 robotics provider adapter | `@omega/core`, `@omega/robotics-adapter` |

## Where to Start for Common Changes

| Goal | Start here | Narrow verification |
| --- | --- | --- |
| Change runtime loop, models, tools, workflows, or evals | `packages/core/src/` | `pnpm --filter @omega/core test` |
| Add or fix a memory backend or recall rule | `packages/memory/src/` | `pnpm --filter @omega/memory test` |
| Add or update a CLI command or TUI feature | `packages/cli/src/` | `pnpm --filter @omega/cli test` |
| Change `omega serve` / `omega deploy` HTTP server | `packages/agent-server/src/` & `packages/studio/src/` | `pnpm --filter @omega/agent-server test` |
| Update local Studio UI | `packages/studio-ui/src/` | `pnpm --filter @omega/studio-ui test` |
| Add a cookbook recipe or public doc | `examples/cookbook/` & `docs/public-docs/` | `pnpm docs:check` |
| Add an Omega Hub entry | `hub/<id>/` | `omega hub check <id> --record` |
