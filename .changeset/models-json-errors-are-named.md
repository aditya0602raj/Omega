---
"@omega/cli": patch
---

Fixed: a mistake in `models.json` or `models.yaml` is now named where it matters. Nothing in a file with an error applies, so its providers read as unknown: `omega chat --backend <id>`, `omega models list --provider <id>` and `omega models add --provider <id>` said only that the name was not known. They now name the file and its first error. A provider that is listed but not in use (the folder is not trusted, or it has no models yet) is explained the same way. `omega doctor` and `/doctor` add a `model registry` row that fails when a file has an error; a project file in a folder that is not trusted is a warning.
