---
"@omega/cli": patch
---

Fixed: every full-screen `omega chat` in a trusted project runs in the profile that the project names, with that profile's keys and model. You name it with `"profile": "work"` in `.omega/chat.config.json` or `.omega/config.json`. Only the first chat of a project did so; later ones started in your default profile and could end with "could not start". The chat in which you trust the folder stays in your own profile and says that the next one uses the project's. Omega 1.9.0 did not read this setting. The profile must exist (`omega profiles create work`), and `OMEGA_PROFILE` goes before it.
