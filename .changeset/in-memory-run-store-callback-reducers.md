---
"@omega/core": patch
---

Fixed: `InMemoryWorkflowRunStore.save` accepts a code-defined workflow with a callback reducer again, as its `saveIf` and `appendCheckpoint` do and as it did in Omega 1.0. The store keeps the live workflow object in process memory, so the function is not lost; `save` had started to throw "Callback reducers are allowed only in code-defined workflows". The file, database and encrypted run stores still refuse such a workflow, because serializing it would drop the function.
