---
"@omega/core": minor
---

Changed: `resolveDefaultBuilderModel` is now shared across brief plans, builder templates, personal agent kits, and `createOmegaAppFromBrief` (honoring `OMEGA_MODEL`, then the first configured vendor key or `AGENTCC_API_KEY`, otherwise `echo`). Generated brief plans and personal kits now expose unregistered scaffold tools, skills, and handoffs on `recommendedTools`, `recommendedSkills`, and `recommendedHandoffs` instead of required `AgentSpec` fields so unedited specs run on stock `runAgent`.

Upgrade: Read `plan.recommendedTools`, `plan.recommendedSkills`, `plan.recommendedHandoffs`, `kit.recommendedTools`, and `kit.recommendedSkills` when inspecting suggested capabilities on generated plans or personal kits, and pass an explicit `model` option if you want a specific vendor model without an API key in `env`.
