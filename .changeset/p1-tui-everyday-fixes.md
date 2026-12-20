---
"@omega/cli": minor
"@omega/core": patch
---

Fixed: everyday problems in the `omega chat` TUI and CLI found by comparing Omega with other agent tools.

- Certificate setup failures now name the problem and the fix, instead of a generic error.
- Stopping a command also stops the background processes it started.
- A rendering crash in the TUI recovers once instead of ending the session.
- The TUI can paste images and text from the Windows clipboard.
- Background updates wait for running bundle sessions to finish instead of cutting them off.
- Memory schema migration fails closed: a store that cannot be migrated is left untouched, and an error explains why.

Added: gateway user revocation, so an operator can remove a user's access.

Added: the TUI shows where a remote workspace runs commands.

Added: portable project snapshots, so a project's Omega state can be exported and restored elsewhere.
