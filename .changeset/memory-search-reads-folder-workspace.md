---
"@omega/cli": patch
---

Fixed: a plain `omega memory put` followed by a plain `omega memory search` in the same folder now finds the record. A put with no `--workspace-id` stores the record under the folder's name and now says so, with the `--workspace-id` flag that reads it back from elsewhere. A search that names no tenant and no scope reads that same folder workspace when the store holds a record of it, and its first line names the workspace it searched (`inferredWorkspaceId` under `--json`). In any other folder such a search is refused as before, naming the flag to use.
