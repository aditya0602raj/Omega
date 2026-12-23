---
"@omega/core": patch
---

Fixed: `createGitBranchStore` can add capabilities to a branch on Windows. Its check that a capability's files stay inside the worktree compared paths with `/`, which never matches a Windows path, so `fork` dropped every capability and still committed the child branch without it. Paths that leave the worktree are refused as before.
