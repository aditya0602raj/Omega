---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: a 429 that says "You exceeded your current quota" and also asks to wait five minutes or less, as Gemini does for its limit per minute, is sent again after that wait. An answer that also has a code such as `insufficient_quota`, or names a quota per day, is still not sent again.

Upgrade: nothing to change. `ModelProviderHttpError.refused` is now `true` for such an answer, so a retry wrapper around the provider waits and sends the request again.
