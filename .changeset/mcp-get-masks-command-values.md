---
"@omega/cli": patch
---

Changed: `omega mcp get`, with and without `--json`, prints `[redacted]` in the place of a credential that it finds in a server's command, arguments or address. This includes the word after `redis-cli -a` and `sqlcmd -P`, and a password that was written as a number. The other values and references such as `${config:NAME}` stay as they are stored, and the configuration file is not changed. `omega migrate` keeps a `${config:NAME}` reference too.
