---
"@omega/cli": patch
---

Changed: `omega chat --backend <name>` with a provider of your own that has no model yet now ends with exit status 1 and says that the provider has no models, and how to add one. In 1.9.0 it ended with exit status 2 and said that there is no such backend. An unknown name still ends with exit status 2. With `--json` and piped input the record changes too: it has `setupRequired` and the cause `startup-auth-failure`, where 1.9.0 gave the cause `startup-unknown-backend`.

Upgrade: a script that tests for exactly 2 in this case should test for any status other than 0, and one that reads the cause should accept the new one.
