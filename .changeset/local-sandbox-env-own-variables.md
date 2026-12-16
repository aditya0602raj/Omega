---
"@omega/core": patch
---

Fixed: a `LocalSandbox` command (and a `DockerSandbox`'s Docker CLI) is spawned with an environment that has no prototype, so an enumerable key on a polluted `Object.prototype` no longer reaches the command as an environment variable, and an `env` that only `Object.prototype` holds no longer replaces the command's environment.

Fixed: with block memory enabled, `OmegaRuntime.run` reads the run input's `userId`, `orgId` and `workspaceId` once. The memory block editors and the run now share that one read, so an id whose getter answers differently on a second read no longer moves the run's tool context, memory writes and recall to another organization.
