---
"@omega/studio": patch
"@omega/cli": patch
---

Fixed: `@omega/studio/module-scope` loads without `@omega/core`, the memory package and esbuild, which it pulled in for one small function. The command line now uses it to find the Node binary for orchestration scripts, instead of loading all of Studio.
