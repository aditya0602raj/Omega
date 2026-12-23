---
"@omega/cli": patch
---

Fixed: a project's `"telemetry": false` setting in `.omega/chat.config.json` now also applies to crash reports and to every command that works in that project, also when the project is named with `--workspace`. A settings file that is there but cannot be read, in the project or in `~/.omega`, now counts as off, and so does a `telemetry` value other than `true`. `omega telemetry status` says so.
