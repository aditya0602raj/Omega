# `@future-agi/omega-core`

Open-source TypeScript agent framework and runtime: agents, multi-agent teams and societies, crash-durable workflows, tools, MCP, 33 model providers, 400 OSS connectors, and Omega Memory.

Requires Node.js >= 22.18.0.

## Install

```bash
npm install @future-agi/omega-core
```

## Quickstart

```ts
import { agent, createOmega, createProviderFromModel, defineCrew } from "@future-agi/omega-core";

const model = process.env.OMEGA_MODEL ?? "openai:gpt-4o-mini";
const app = createOmega({
  providers: [createProviderFromModel(model)],
  agents: [
    agent({ id: "researcher", name: "Researcher", instructions: "Find concise facts.", model }),
    agent({ id: "writer", name: "Writer", instructions: "Write plainly.", model })
  ]
});

const crew = defineCrew({
  app,
  tasks: [
    { id: "research", agent: "researcher", description: "List two facts about {topic}." },
    { id: "summary", agent: "writer", description: "Summarize {topic} in one sentence.", context: ["research"] }
  ]
});

const result = await crew.kickoff({ topic: "tides" });
console.log(result.finalOutput);
```

## Key capabilities & subpaths

- **Root export (`@future-agi/omega-core`)**: `runAgent`, `createOmega`, `agent`, `tool`, `defineWorkflow`, `defineCrew`, `DurableRunController`, `DurableRunWorker`, `FileMemoryStore`, `createProviderFromModel`, and model/MCP/governance primitives.
- **Connector catalog & Virtual MCP router (`@future-agi/omega-core/connector-catalog`)**: 400 OSS connectors (171 native REST/GraphQL connectors with 2,235 typed tools + 229 official MCP servers), `DynamicToolRouter`, `TenantAuthVault`, and `VirtualMcpSession`.
- **Testing (`@future-agi/omega-core/testing`)**: deterministic wire replay and scripted model providers for keyless CI tests.
- **Schemas, releases, evals & prompts**: `@future-agi/omega-core/schema`, `@future-agi/omega-core/releases`, `@future-agi/omega-core/prompts`, `@future-agi/omega-core/online-evals`.

## Workflow shared state channels

`defineWorkflow({ state })` supports typed opt-in state channels with named reducers (`append`, `sum`, `merge`, `last`, `messages`). Steps update channels via `outputKey` or `returnsCommand: true` (`{ omegaCommand: { update } }`) and read committed superstep state via `config.inputFrom: "state"` or `{{state.<channel>}}`. See [Workflow execution](https://docs.futureagi.com/docs/omega/concepts/workflow-execution).

## Functional API

`entrypoint({ name }, fn)` and `task(name, fn)` provide durable functional workflows with automatic task journaling, `interrupt(payload)` / `resume`, and `stream(input, { threadId, streamMode })` (`updates`, `values`, `custom`, `debug`, `messages`, `tasks`, `checkpoints`). See [Workflows](https://docs.futureagi.com/docs/omega/orchestration/workflows).

## Reference: Docker machine provisioner

For isolated container execution and local Docker provisioners (`DockerSandbox`, `createDockerMachineProvisioner`), see the [Docker deployment guide](https://docs.futureagi.com/docs/omega/deploy/docker) and [Sandboxes](https://docs.futureagi.com/docs/omega/integrations/tools/sandboxes).

## Documentation

- [Omega documentation](https://docs.futureagi.com/docs/omega/overview)
- [SDK API reference](https://docs.futureagi.com/docs/omega/reference/sdk-api)
- [Cookbook](https://github.com/future-agi/omega/tree/main/examples/cookbook)
- [GitHub repository](https://github.com/future-agi/omega)
