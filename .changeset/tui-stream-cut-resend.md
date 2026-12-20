---
"@omega/cli": patch
---

Fixed: in `omega chat`, a reply whose connection dropped partway through no longer leaves the half-shown answer on screen followed by a failed turn. The chat sends the reply once more and the new reply replaces the partial one, with a one-line notice that the connection dropped. A tool call the cut reply had started to stream is marked as not run. It is sent again only once per model call, never when retries are off (`--max-retries 0` or `OMEGA_MODEL_RETRY=off`), and never when Omega cannot tell that a resend is safe (provider-side tools, a remote MCP approval, a request marked non-idempotent).
