---
"@omega/cli": patch
---

Security: on Linux, the shared-tools sandbox (`OMEGA_SOCIETY_SHARE_TOOLS`) no longer reports `network: off` or kernel read confinement it does not have. Core's Linux Landlock layer confines shell writes only, and this sandbox never applied it, but its report read Landlock as active and said the code had no network (model-written code could reach a loopback listener). A `node` without the stable `--permission` flag also ran the code instead of refusing it. The report now names `kernel: none` on Linux and Windows, says `HAS network` with a Node older than 25, and refuses to run where nothing confines reads, as the docs describe.
