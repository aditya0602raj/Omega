---
"@omega/cli": patch
---

Fixed: Studio checks an experiment judge's params against what its kind reads before any row runs. `POST /studio/v1/experiments` and run evaluations answer 422 naming a param the kind does not read (`workflow.max_duration_ms` with `{ "ms": 60000 }` names `ms` and says it takes `max`), a param of the wrong type, or a missing one the judge checks for (`output.contains` with no `text`, `all` or `any`), instead of scoring every row with a default. A `description` note, which `omega evaluators list` shows, is still accepted on every kind. Registry judges are checked when an experiment or run evaluation uses them. A replay's branch name now says the step it continues after ("Replay after step 1"), so it no longer reads as one step before the "Rerun from step 2" button that made it.
