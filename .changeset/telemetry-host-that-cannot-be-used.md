---
"@omega/core": minor
"@omega/cli": patch
---

Fixed: a PostHog host that was set but cannot be used, in `OMEGA_POSTHOG_HOST` or in `telemetry.posthogHost` of managed settings, now turns telemetry off. Before, Omega Studio, `omega serve` and the SDKs sent the events to the default host instead. A host must be a full `http://` or `https://` address without a user name or password. `omega telemetry status` and the telemetry switch in Omega Studio give the reason, and the telemetry status has a new `source` value, `host`. In the CLI, a `telemetry` switch of the wrong kind in managed settings, such as `"enabled": "false"`, now also counts as off.
