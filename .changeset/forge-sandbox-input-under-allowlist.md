---
"@omega/core": patch
---

Fixed: a sandbox-runtime forged tool whose input holds a `$` or a backtick now runs in a `LocalSandbox` that has a `commandAllowlist`. The forge passes the input as JSON in `OMEGA_FORGE_INPUT`, and the allowlist refuses an environment value that holds a command substitution, so such a call was refused before the tool started. The forge now writes `$` and the backtick as JSON `\u` escapes: the tool reads the same input, and the value holds nothing a shell could expand.
