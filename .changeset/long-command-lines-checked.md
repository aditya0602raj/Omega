---
"@omega/core": patch
"@omega/cli": patch
---
Fixed: a command line with a long list of names, or a loop over one, is now checked whole. Where a line has more levels, words or values than Omega checks, the chat now asks, also in full access, and the card says where the check stopped. Omega refuses such a line when nobody can answer, when a managed policy is set, and when the permission profile has a deny rule for commands. Where no rule and no protected path is set, nothing changes.

Upgrade: with a deny rule for commands, a managed policy, or protected paths and nobody to ask, a line nested in more than eight shells is now refused. Save it as a script file and run that file. In `@omega/core`, this applies to a sandbox with `commandDenylist`, `forbiddenPaths` or `forbiddenNames`.
