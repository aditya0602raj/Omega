---
"@omega/cli": patch
---

Fixed: the full-screen chat gets through an outage of two seconds. When a provider refuses a request (HTTP 429 or 500), the chat now waits at least half of 0.5, 1 and 2 seconds before each of its three new tries. Before, each wait could be anything from nothing up to that time, so all the tries were sometimes over within a second and the message failed. The other half of each wait is still random, so helper agents that were refused at the same moment do not all ask again at the same moment.
