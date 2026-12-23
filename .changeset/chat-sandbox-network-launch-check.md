---
"@omega/cli": patch
---

Fixed: `omega chat` checks the sandbox network settings together before anything starts. `--sandbox-network allowlist` without `--sandbox-egress-allowlist` printed an error in internal terms and, with an MCP server configured, never exited. It now exits with code 2 and says which flag is missing. The same check covers a host list without the allowlist network, a host list entry that is not a host, and settings from `OMEGA_SANDBOX_NETWORK`, `OMEGA_SANDBOX_EGRESS_ALLOWLIST` or a permission profile. An `OMEGA_SANDBOX_NETWORK` value Omega does not know is refused; before, it meant full network.
