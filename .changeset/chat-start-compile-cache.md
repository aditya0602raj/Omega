---
"@omega/cli": patch
---

Changed: `omega chat` keeps the compiled form of Omega's program between starts, so later chats open faster. In 12 starts each of the same program on one Linux machine, the chat is ready after 1.27 seconds instead of 1.89 (median), and the first typed letter shows after 0.34 instead of 0.46. The files take about 13 MB in `~/.omega/compile-cache`, which only you can read. The first chat makes the folder, and the second fills it, which takes that start 0.12 seconds longer. A chat whose commands can write `~/.omega`, for example with the sandbox off, deletes the folder. Every Omega version has its own files, and a new version deletes the old ones. `omega doctor` says when a start does not use the folder and why. `NODE_DISABLE_COMPILE_CACHE=1` turns it off, and a `NODE_COMPILE_CACHE` you set yourself is used instead. Not on Windows.
