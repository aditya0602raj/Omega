---
"@omega/studio": minor
---
Added: `confinedSourceNodeCommand(args)`, which returns the command that runs source held in a string (`-e`) with the Node that is running, for a sandbox to run. It refuses a script, and every option except the ones that limit the program and `--import` with a `data:` URL.
