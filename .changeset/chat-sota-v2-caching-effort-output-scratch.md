---
"@omega/core": minor
"@omega/cli": minor
---

<!-- api-compatible: @omega/core#COMMAND_OUTPUT_DEFAULT_CHARS - reduces default inline stdout head/tail cap from 25,000 to 10,000 characters while preserving full output spill to disk and explicit maxOutputChars overrides -->
<!-- api-compatible: @omega/core#COMMAND_STDERR_DEFAULT_CHARS - reduces default inline stderr cap from 15,000 to 4,000 characters while preserving full output spill to disk and explicit maxOutputChars overrides -->

Added: support `OMEGA_ANTHROPIC_NATIVE=1` gateway routing over Anthropic `/v1/messages` with sticky `metadata.user_id`/`session_id` prompt-cache routing, optional read-only `LocalSandboxPolicy.extraReadOnlyPaths` with anti-leak and canonical symlink containment, DeepSeek V4+ / hybrid gateway reasoning effort profiles, Turn-1 static `shell_output`/`shell_kill` visibility, immutable Turn-0 system prompt prefix caching, compact plain-text `shell` output projection with bounded `10,000`/`4,000` inline caps, and single-gate `preFinishCheck`/`contractVerifier` coordination.
