---
"@omega/agent-server": minor
"@omega/cli": minor
"@omega/core": minor
"@omega/sdk": minor
"@omega/studio": minor
"@omega/studio-protocol": minor
---

Changed: Add GPU deployment size tiers (`gpu-t4`, `gpu-l4`, `gpu-a10g`, `gpu-a100`) and optional `DeploymentSizesOptions` filtering (`includeGpu`) across deployment control-plane APIs, SDK types, CLI `omega deploy --size`, and Studio deploy refusals (`gpu_unsupported` with optional `size`); add signed release provenance verification for Omega CLI installs; expose `OpenAIResponsesAdaptiveProvider.billingSource` in `@omega/core`; and allow `StudioChangeSources.settled` in `@omega/studio/testing` to return a `Promise`.

Upgrade: If your consumer exhaustively switches on `StudioDeployEvent` refusal `reason` values from `@omega/studio-protocol` or `@omega/studio-protocol/client`, handle the new `"gpu_unsupported"` refusal reason (which may include an optional `size` string).

<!-- api-compatible: @omega/sdk#DEPLOYMENT_SIZES - appends GPU tier identifiers after the existing CPU sizes ("small", "medium", "large"), so every existing CPU size caller and literal continues to work -->
<!-- api-compatible: @omega/sdk#DeploymentClient.sizes - adds an optional options parameter, so existing zero-argument callers continue to work unchanged -->
<!-- api-compatible: @omega/sdk#DeploymentControlPlane.sizes - adds an optional options parameter, so existing zero-argument callers and custom control-plane implementations continue to work unchanged -->
