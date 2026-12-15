# Open-Core Repository Split & Hygiene Reference

`future-agi/omega` is the public Apache-2.0 Omega framework repository. This document records the open-core boundary and ongoing repository hygiene rules that govern what belongs in this public repository versus the separate private product repository.

## Public Repository Boundary

`future-agi/omega` contains the public runtime, organs and societies, self-improvement primitives, harnesses and benchmarks, CLI/TUI, local Studio, providers, schemas, examples, SDKs, and public client contracts. The separate private product repository contains the hosted Console, product site, managed control plane, billing/auth/org operations, desktop app, and proprietary hosted implementations.

The dependency graph is strictly one way: the private repository depends on `future-agi/omega`; `future-agi/omega` has no dependency on any private repository, service checkout, or internal fixture.

## Ongoing Tree & History Hygiene

Every pull request is verified automatically by `pnpm check:product-boundary`, `pnpm check:repository-hygiene`, `pnpm check:env-contract`, and `gitleaks`:

- **No private imports or sibling paths:** Public packages, tests, scripts, examples, and CI must build and pass from a clean clone of `future-agi/omega` with zero private code or credentials.
- **No internal working notes or credentials:** Tracked files must not contain secrets, private endpoints, personal paths, or internal process scratch records.
- **Public contract discipline:** Shared wire protocols and schemas live in `future-agi/omega` as versioned contracts (`api-reports/`, `schemas/`); hosted implementation details stay in the private repository.
- **Secret rotation:** If a credential is ever exposed in a commit or log, rotate or revoke it immediately—removing it from a later commit does not make an exposed secret safe.

See [ARCHITECTURE.md](../ARCHITECTURE.md) and [docs/OPEN-CORE-BOUNDARY.md](OPEN-CORE-BOUNDARY.md) for the package map and detailed ownership policy.
