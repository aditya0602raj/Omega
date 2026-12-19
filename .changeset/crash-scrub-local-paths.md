---
"@omega/cli": patch
---

Crash reports no longer send local folder or file names. The scrubber already replaced the home directory with `<home>`, but it kept the folders after it (`<home>\Desktop\<project>\…`). It also left Windows paths on other drives and UNC paths (`D:\work\…`, `\\server\share\…`) untouched, and missed folder names with spaces or non-ASCII letters. All of these now become `<path>`, or `<home>/<path>` and `<workspace>/<path>`, keeping any line and column. Paths inside Omega's own packages still read `<repo>/node_modules/…`.
