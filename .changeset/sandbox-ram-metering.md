---
"@omega/sandbox-hosted-provider": minor
---

Changed: hosted sandbox metering now matches the published sandbox price. `SEALED_SANDBOX_PRICING.ramPerGibHourUsd` is `0.015`, so `hourlyComputeRateUsd`, `SandboxMeteringLedger` and the Docker backend's resize `hourlyRateUsd` charge $0.048/vCPU-hour plus $0.015/GiB-hour of RAM while a sandbox is active. Paused time still costs $0.
