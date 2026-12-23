---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: the full-screen chat asks at most once more for an answer that has begun, however it fails. An answer that went silent and an answer that was cut were counted apart, so one that failed both ways was asked for, and paid for, three times. A request that the provider refuses (a 429 or a 503) costs nothing and is still sent again up to `--max-retries`. When a request goes silent before any of its answer arrives, it is sent again once; when the answer to that second request is then cut after some text, the chat asks a third time, so that you get a whole answer.

Fixed: for a run of your own, the `maxRetries` of `modelRetry` with `resendStreamCutAfterOutput` now also covers answers that go silent after some text.
