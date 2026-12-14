---
"@omega/cli": patch
---

Changed: `omega serve` caps concurrent runs at twice the CPU count (at least 4, at most 32) when `OMEGA_SERVE_MAX_CONCURRENT_RUNS` is unset, sheds excess run starts with `429` and `Retry-After`, and answers `/health` ahead of run handling. A local Docker redeploy of a bridge project stops the live revision before it starts the new one, and is refused when the deployment must never be stopped in place (`refuseInPlaceReplace`) or is served behind a front. `/sandbox status` says PARTIALLY CONFINED on Linux hosts where the mount namespace hides the home credential stores, and `omega deploy` lists the forwarded variable names. Chat rates `npm exec`/`x`, `bun x`, `pnpm dlx`/`exec` and `yarn dlx` high after global options too, and gates code piped into an interpreter or shell; a pipe into jq, `awk -f`, bc or an argv-code interpreter (`python3 -c`, `node -e`) is not piped code.
