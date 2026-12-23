---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a model server that restarts for a moment no longer ends the answer in the full-screen chat. A refused connection is tried again in every `omega` command, by the same rules as a 503. Before the model has answered for the first time, the chat tries once more, after about a second, and then says at which address nothing is listening and how to start the server. `OMEGA_MODEL_RETRY=off` now also holds for the full-screen chat's model calls.

Upgrade: nothing to change. In code, a call through `createModelHttpFetch()` (the default for `vertex:` models) that is refused is now sent again within `maxRetries`, as it already was through the default fetch. Pass `retry: false` or `maxRetries: 0` to keep one attempt.
