---
"@omega/cli": patch
---

Fixed: `omega providers add ... --project --discover` and `omega providers discover <id>` ask the server of the entry they file models under. When the same provider id was in both `models.json` files and the folder was not trusted, the request went to the global entry's server with its key, and its models were filed in the project file. `omega providers discover` now also takes `--project` and `--global`; the flags were ignored before. A project entry in a folder that is not trusted, or one you have not confirmed, is refused and no request is sent.
