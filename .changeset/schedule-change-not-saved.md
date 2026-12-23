---
"@omega/cli": patch
---

Fixed: `/schedule` says when a new task could not be saved, for example in a folder that cannot be written, with the reason. The full-screen chat still runs such a task, until its window closes; line mode does not schedule it. `/schedule cancel` no longer reports a change that could not be saved as done.
