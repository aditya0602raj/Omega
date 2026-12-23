---
"@omega/cli": patch
---

Fixed: a mistake in a permission profile no longer removes its protection without a word. In `permission-profiles.json`, an unknown setting (such as `denny` for `deny`), a `sandboxNetwork` or `mode` value Omega does not know, a tool or host list that is not a list of names, or a file that is not valid JSON now refuses the profile with exit code 2 and names the file and the setting. Before, the bad part was skipped and the chat ran with full network or without the tool rule. In managed settings, a `sandbox.network` or profile `sandboxNetwork` value that is not a known name now means `none` instead of no limit.
