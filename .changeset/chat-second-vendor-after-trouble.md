---
"@omega/cli": patch
---

Fixed: in the full-screen chat with keys for two vendors, a message no longer ends without an answer when the first vendor says it limits the rate, is overloaded or has a server error, is asked again, and then goes silent, drops the connection or refuses the request for another reason. The chat now asks the other vendor, as it did in 1.9.0, and as it does when the message ends on the first kind of error. With `--max-retries` the number is the limit for both vendors together: the chat no longer starts a new count when it changes vendor. The last of these requests goes to the other vendor when the first one is in trouble, and with `--max-retries 0` the message is sent once. The question before a chat leaves a subscription for a paid route, offline mode and a company's list of allowed vendors apply as before.
