---
"@omega/gateway": minor
"@omega/cli": patch
---

Fixed: a message is answered after the next start when `omega gateway` was killed, crashed or lost its terminal while answering it. The record that keeps a message from being answered twice counted it as handled when its turn started, so the next start skipped it. It now says which process is answering, and counts the message as answered once Telegram has accepted the reply. While a running copy of the bot answers a message, another copy neither runs nor confirms it.

`GatewayDedupeStore` has two new optional methods for this, `begin` and `finish`, and `GatewayRunner` has `finish`. Call `handle` with `confirms: true`, then `finish` once the reply was delivered, or `release` when it was not. Until then the message runs again if the process ends. A `duplicate` result has `running: true` while another process answers the message. `createTelegramPoller` does this with `concurrentDispatch`. Without `confirms`, a message is still recorded for good as its turn starts.

Upgrade: nothing to change. A `dedupeStore` without `begin` works as before.
