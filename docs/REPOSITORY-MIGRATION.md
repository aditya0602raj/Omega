# Open-Source Repository Split and Boundary

This document records the repository split architecture between `omega` (the open-source repository) and the private Future AGI platform repository, together with the automated checks that keep the boundary self-contained.

## Repository Structure

`omega` contains the public runtime, organs and societies, self-improvement primitives, harnesses and benchmarks, CLI/TUI, providers, schemas, examples, SDKs, and public client contracts. The private companion repository contains the Console, product site, managed control plane, billing, organizational operations, desktop app, deployment orchestration, and proprietary hosted services.

The dependency graph is one way:

- The private companion repository may consume published `omega` packages or a local linked build.
- `omega` has no dependency on the private repository in source imports, package manifests, build scripts, tests, examples, documentation, or CI workflows.

## Boundary and Tree-Hygiene Enforcement

Contributors and maintainers verify the boundary locally and in CI with three automated checks:

- `pnpm check:product-boundary` (`scripts/check-product-boundary.mjs`, `scripts/check-platform-sdk-imports.mjs`): verifies public package dependency graphs, packed artifacts, and imports stay free of private package dependencies.
- `pnpm check:repository-hygiene` (`scripts/check-repository-hygiene.mjs`): scans tracked files to block internal scratch paths, personal home paths, credentials, generated run artifacts, and unreviewed program records.
- `node scripts/check-public-docs.mjs --only no-internal-ids`: blocks internal tracker identifiers and internal vocabulary from reader-visible documentation pages.

## Contributing Across Repositories

Maintainers working across `omega` and a private checkout land portable contracts and tests in `omega` first, build or pack the affected `@omega/*` packages locally, and link them in the private checkout rather than adding cross-repository path imports. See [CONTRIBUTING.md](../CONTRIBUTING.md) and [OPEN-CORE-BOUNDARY.md](OPEN-CORE-BOUNDARY.md).
