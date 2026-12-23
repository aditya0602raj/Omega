---
"@omega/core": patch
---

Fixed: checking a command line with a very long file name pattern is faster, and a bracket expression such as `[[:name:]]` is read the same however long the name in it is. One that shells may read in different ways, such as `[[=a=]]`, counts as any name.

Upgrade: nothing to do in code. `@omega/core` has no changed exports. A command line with such an expression is refused when the rest of the pattern fits a protected path.
