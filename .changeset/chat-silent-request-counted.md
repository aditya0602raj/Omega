---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: with retries off, a request that goes silent is now sent once, like any failed request. `omega chat` and `omega run --backend` sent it a second time with `--max-retries 0`, a saved `maxRetries` of 0 or `OMEGA_MODEL_RETRY=off`. A number you give is now the most a failed request is sent again, silence included; it could be one more before. Without a number a silent request is still sent once more and does not use up one of the default retries. With or without a number, two silences in a row end the call. With `-p`, `--json` and in line mode, a silence, another failure and a silence again do not; in the full screen they do, as before.

Changed: for a program of your own, `retry: false`, `maxRetries: 0` and `OMEGA_MODEL_RETRY=off` now also hold for a stream that goes silent. A run whose own `modelRetry` you set still follows that; if you give a number both there and in a provider's `retry`, one model call shares the smaller number. A `maxRetries` you pass to `createRetryingModelProvider`, to a provider's `retry` or to a run's `modelRetry` now includes the resend of a silent stream. Without one, that resend still comes on top of the default count.

Upgrade: nothing to change in most programs. If yours turns the retry off and relied on the second request after a silent one, set `maxRetries` to 1.
