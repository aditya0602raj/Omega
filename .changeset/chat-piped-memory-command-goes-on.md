---
"@omega/cli": patch
---

Changed: with piped input, `/memory`, `/forget`, `/learned`, `/rollback` and `/dream` no longer end `omega chat` when Omega cannot open the memory file. The command says why on standard output and the chat goes on with the lines after it. The exit status is 1 at the end, as before.

Upgrade: a script that pipes prompts after such a command can now send more model requests than before. To stop at the first failure, run the memory command on its own first and check its exit status, for example `omega chat -p "/memory"`.
