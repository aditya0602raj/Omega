---
"@omega/core": minor
"@omega/cli": minor
---

Changed: `omega chat` and `omega web` now also protect the variants of `.env`: `.env.local`, `.env.production`, `.env.development.local` and any other `.env.<name>`, in every folder of the workspace, and a `.env` in a subfolder, such as `packages/api/.env`. File reads and writes, searches, instruction-file imports and the diffs chat puts in a model prompt all follow. A shell command that reads a usual variant, or copies from it, is refused; one that creates, changes or loads it asks first. The usual ones are `local`, `dev`, `development`, `test`, `staging`, `prod`, `production`, `preview` or `ci`, each also with `.local` after it. Templates stay readable and writable: a name whose last part is `example`, `sample`, `template` or `dist`, such as `.env.example` and `.env.local.example`. `.envrc` is not covered.

Added: `sandbox.allowRead` in your own `~/.omega/config.json` lists protected names or paths the agent may read, for file reads, searches and shell commands: `{ "sandbox": { "allowRead": [".env.local", "packages/api/.env"] } }`. A refused read says what to add. It is for reading only, a project's config cannot set it, and managed settings can turn it off with `sandbox.disableAllowRead`. A script started with full access, where nobody can answer, may use `.env.<name>` files and a `.env` in a subfolder without it; Omega names them on stderr, one line each for the first five.

Added: `antiLeak.allowedReads` opens single forbidden names or paths of a `LocalSandbox` for reading, and `antiLeak.readRefusalHint` adds a sentence to a refused read.

Upgrade: nothing to change for `@omega/core` users. In chat and web, if your agent reads or edits a file such as `.env.local`, that call is now refused and the refusal names the file, as with `.env`. So is a command that reads it, such as `cat .env.local`. A command that creates or loads it, such as `cp .env.example .env.local` or `node --env-file=.env.local app.js`, asks first, and runs without a question under full access. To let the agent read such a file, or a `.env` in a subfolder, add it to `sandbox.allowRead` in your own `~/.omega/config.json`; the refusal prints the exact text. A script that runs `omega chat` with full access and no terminal reads and writes these files as before.
