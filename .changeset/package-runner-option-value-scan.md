---
"@omega/core": patch
---

Fixed: the command risk classifier now finds `npm exec`/`npm x`, `pnpm dlx`/`pnpm exec`, `yarn dlx` and `bun x` behind global options it does not know, such as `npm --otp <code> exec`, `npm -L project exec`, `npm --reg <url> exec` and `npm --yes true exec`. After an unknown option without `=`, the next word may be that option's value, so a remote-code subcommand after it is still rated high risk and asks for approval instead of auto-running.
