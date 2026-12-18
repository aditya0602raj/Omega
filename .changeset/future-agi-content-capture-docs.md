---
"@omega/core": patch
---

Changed: Future AGI tracing sends no prompts, answers or tool input and output unless `OMEGA_FI_CAPTURE_CONTENT=true`. Releases up to `v1.0.1` sent content by default; the default is off from `v1.1.0` (`1.2.0` was the first npm release with it off).

Upgrade: set `OMEGA_FI_CAPTURE_CONTENT=true` in the environment of every process that runs agents to keep sending content to Future AGI.
