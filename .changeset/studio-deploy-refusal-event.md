---
"@omega/studio-protocol": minor
---

Changed: `StudioDeployEvent` has a fourth arm, `{ refusal: { reason, dependency?, packageManager? } }`. A server-side deploy adapter emits it when it refuses to deploy, for example on a local-path or workspace dependency, a missing or mismatched lockfile, or Docker being missing or unreachable. `StudioDeploySnapshot` has a new optional `failureReason`: the fixed, sanitized explanation of such a refusal when `state` is `"failed"`.

Upgrade: code that switches over `StudioDeployEvent` and treats `phase`, `url` and `accessToken` as the only arms must handle `refusal` too, for example by reporting `refusal.reason` as the cause of the failed deploy. Code that only emits deploy events, or only reads `StudioDeploySnapshot`, needs no change.
