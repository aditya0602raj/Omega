---
"@omega/cli": patch
---

Fixed: in `/model`, the pinned `Log in / add a provider` row no longer shows a skipped number (such as `39.` below `37.` on a `17–37 of 38` windowed list) and uses clean ASCII `+` instead of fullwidth `＋` (which rendered as a missing-glyph box in Menlo).

Added: `/` type-to-filter on the `/model` provider list (matching provider name, vendor id, or default model), with `Ctrl-U` to clear the query, `Esc` to exit filter mode before closing the picker, and bracketed-paste marker sanitization on both provider and model filters.
