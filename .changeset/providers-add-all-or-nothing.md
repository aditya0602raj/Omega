---
"@omega/cli": patch
---

Fixed: `omega providers add --discover` saves everything or nothing. It used to store the key and the provider first and then ask the server, so a wrong key or an address that did not answer exited 1 with the provider half set up, the same command was refused the second time, and `--replace` had already overwritten a working entry. The server is now asked first. On failure the command still exits 1, says that nothing was saved (or that your entry is unchanged), and the same command works once the cause is corrected; `--json` has `"saved": false` and the error. Run it without `--discover` to add a provider whose server is not up yet.

`omega providers add` also refuses a key with a space or a line break in it, and checks headers, before it stores the key. `--discover` with an `--auth-env` variable that is not set, or with `--project` in a folder that is not trusted, is refused before anything is saved. A 404 from an address without a version suggests `/v1`, and `--replace --discover` keeps your default model while the server still lists it.
