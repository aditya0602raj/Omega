---
"@omega/cli": patch
---

Fixed: `omega provider check`, `capabilities` and `catalog` work for a provider you added. They knew the built-in providers only, so `omega provider check acme/chat-1` said that the reference was not qualified, `capabilities` called it a bare model id, and `catalog acme` printed nothing and exited 0.

- `check` names the provider's address and the key it uses (an environment variable, a stored account, or none), exits 1 with `no_credential` when the key is missing, and says when the model is not in the provider's list. `--live` asks that provider's own server for its models with its own key and saves nothing.
- `capabilities` shows what `models.json` states about the model, and says that the rest is unknown and how to set it.
- `catalog` lists the providers you added, alone and in the full list (`"custom": true` with `--json`). A provider that does not exist is now named and exits 1.
- A provider that is listed but not in use, or whose `models.json` has a mistake, is refused with the reason, and a reference that cannot be used says which part is wrong and shows the form.
