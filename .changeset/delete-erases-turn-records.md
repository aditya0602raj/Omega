---
"@omega/cli": patch
---

Fixed: `/delete confirm` also erases the local records of the session's past turns (`trajectories.jsonl`), which held what you asked in each turn. The receipt says how many are gone. Records of other sessions, other projects and other users stay, and records already sent to a TrajectDB server stay there.
