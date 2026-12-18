---
"@omega/core": minor
"@omega/memory": patch
"@omega/cli": patch
---

Changed: Harden scale and runtime behavior across TrajectDB batching, memory dreaming deduplication, sandbox orphan reaping, elastic society exits, transient 429 retries, remote A2A conversation stores, large-diff TUI approvals, workflow wait-resume prompts, and the Python LangGraph starter bridge.

Upgrade: The TrajectDB sink started from `OMEGA_TRAJECTDB_URL` keeps up to `OMEGA_TRAJECTDB_MAX_TRAJECTORIES` trajectories in memory (default 512; `createTrajectDB({ maxTrajectories })` for your own instance) and waits up to `OMEGA_TRAJECTDB_EXIT_FLUSH_TIMEOUT_MS` (default 3000) for its exit flush.
