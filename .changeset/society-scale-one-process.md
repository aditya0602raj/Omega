---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: many societies in one process no longer slow every society start and model call as their number grows. Starting a society reads only its own `.omega/societies` directory; old run files are removed in the background, at most once every ten minutes per working directory, never a file a run in the process holds. The run's own default queue file is written without an fsync on the event loop (a caller's `queueFilePath` keeps its fsync per event). Credential masking no longer checks every environment variable's name on each model call: it re-reads the credential-named values and registered sources each call, and checks names again only when the set of variables changes. Added `durableDispatch.inMemory` to keep a run's work queue in memory with no file; `omega society run` and `omega chat` use it, as nothing in the CLI resumes a society run.
