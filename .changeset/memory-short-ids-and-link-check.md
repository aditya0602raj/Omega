---
"@omega/cli": patch
---

Fixed: `omega memory block attach`, `omega memory block detach`, and local `omega runs` commands (`get`, `pause`, `resume`, `cancel`) now resolve printed 8-character short IDs (failing with a clear ambiguity error when multiple IDs match or not-found when none match), and `omega memory link create` now validates that both source and target IDs exist in the store before creating a link.
