---
"@omega/bench": minor
"@omega/cli": patch
---

Added: `createTauBenchReferenceRunManifest` plans an Omega route with `agent: "omega"` (tau2's telecom `base` split, run from a git checkout of omega), and every tau-bench manifest says which agent runs in `agentRoute` and `agentLabel`; the default `llm_agent` plan keeps its manifest id. `omega bench tau-plan --agent omega` plans that route, and `omega gaia fetch --out <tasks.json>` writes a GAIA validation tasks file with your own `HF_TOKEN`, exiting 1 with `GaiaDatasetAccessError` when Hugging Face refuses access.
