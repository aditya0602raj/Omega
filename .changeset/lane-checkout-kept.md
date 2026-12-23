---
"@omega/cli": patch
---

Fixed: Omega no longer loses a background lane's work when you cancel the lane, leave the chat, or start a chat a day later. It saved the lane's uncommitted files as a patch and then removed the checkout, also when the checkout held work that a patch cannot hold, or had changed since the patch was taken. Leaving the chat did not say where the patch was. The sweep at start removed checkouts without a session record whatever they held. Now a checkout goes only when a patch or a branch has everything in it. One with commits that no other branch has, a changed submodule, a repository inside it, or contents git cannot read stays. The cancel receipt, one line when you leave the chat, the sweep, `/task` and `/tasks` name the patch or the checkout and say how to get the work back. Files that git ignores still go with the checkout: the patch and the cancel receipt name them. The attempts that a best-of run does not pick are saved as patches too.
