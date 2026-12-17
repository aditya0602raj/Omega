---
"@omega/cli": patch
---

Fixed: fix TUI startup escape-sequence interleaving (`[?2004h;5;69m`) by emitting alt-screen, bracketed-paste, and enhanced keyboard sequences synchronously before non-blocking stdout and `render()`, route mouse mode toggles through `writeTtyControlSequence`, and add cursor show (`\x1b[?25h`) to terminal restore. Replace Menlo-incompatible Braille spinner with geometric glyphs, collapse duplicate streaming interrupt hints, combine conflicting SlashMenu "more" counters and deduplicate its footer, distinguish Forward Delete (`\x1b[3~`) from macOS Backspace in Composer, keep prompt cursor visible when `/` is open, route cursor blink through motion, fix Markdown bold styling and streaming/settled width alignment, remove the noisy `/links` banner, deduplicate `no model — /login` in StatusBar, and wire overlay viewport dimensions and `onStrayBackspace` in App.
