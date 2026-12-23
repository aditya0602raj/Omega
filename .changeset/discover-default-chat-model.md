---
"@omega/cli": patch
---

Fixed: `omega providers discover` and `omega providers add --discover` no longer make the first model a server lists the default without a word, which could be an image, speech or embedding model. They now pick a chat model by its name, the same one whatever the order of the list, print it with the command that changes it, and add it to the `--json` receipt as `defaultModel`. When nothing listed looks like a chat model, no default is set. `omega providers discover <id> --default-model <id>` sets it; a default you already have is kept. A provider in `models.json` with no `defaultModel` still starts on the first model listed for it in the file, now skipping one whose name says it is not a chat model.

When a provider has no default and lists only such models, a chat that names no model is refused with nothing sent and says how to name one or set the default. It used to send the prompt to the first model listed. `omega provider catalog` shows no default for it, and automatic failover passes over it.

The first-run quick setup names the model on its card and in the chat after it is chosen, and does not offer a provider whose default model is not a chat model.
