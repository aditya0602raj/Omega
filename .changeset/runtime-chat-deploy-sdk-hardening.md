---
"@omega/agent-harness": minor
"@omega/core": minor
---

Changed: no silent local host execution. `createHarnessAgent` takes `sandboxKind: "container"` or `"local"` (with `sandboxContainerImage` for the container image) and refuses to start without `sandboxKind`, `sandboxFor` or `dedicatedTaskContainer: true`; `defineHarness` and `defineWorkAgent` refuse a config without `sandbox`; `compileAgentDefinition` refuses a definition without `sandbox.kind`; and `toManagedAgentSpec` refuses a call without `sandboxKind`. This breaks callers that relied on the old local default; these entry points are evolving or experimental, so the bump is minor.

Upgrade: pass an explicit choice. `createHarnessAgent({ sandboxKind: "container" })` (or `"local"`, or `sandboxFor`); `defineHarness({ sandbox: "container" })` and `defineWorkAgent({ sandbox: "container" })` (or `"local"`, or a `SandboxProvider`); in an agent definition file add `sandbox:` with `kind: container` or `kind: local`; and `toManagedAgentSpec(def, { sandboxKind: "container" })`.
