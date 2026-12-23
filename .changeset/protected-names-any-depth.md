---
"@omega/core": minor
"@omega/cli": patch
---

Changed: `omega chat` and `omega web` now protect `.git` and `.ssh` in every folder of the workspace. File tools refuse them, `grep` and `find_files` leave them out, and so do the diffs chat puts in a model prompt. `git` commands in a nested repository, a submodule or a worktree work as before. `.env`, `.omega` and `secrets` stay protected at the root only, so `.env.local`, `packages/api/.env` and `packages/api/.omega` stay readable and writable. A folder added with `/sandbox-add-read-dir` stays readable.

Added: `antiLeak.forbiddenNames`, file and folder names a `LocalSandbox` or `DockerSandbox` refuses at any depth. `forbiddenPaths` entries are paths from the root, as before. An entry may end in `.*`: `.env.*` covers `.env.local`, `.env.production` and the like, and not the templates, whose last part is `example`, `sample`, `template` or `dist`. In a shell command it covers the usual variants: `local`, `dev`, `development`, `test`, `staging`, `prod`, `production`, `preview` and `ci`, each also with `.local` after it. `createForbiddenNameTest` answers the same rule for one name.

Upgrade: nothing to change for `@omega/core` users. A remote sandbox refuses a policy that sets `forbiddenNames`. A custom sandbox with a `searchProtection` method can return the names in `excludedNames`. In chat and web, if your agent reads or edits a file with one of these names in a subfolder, such as `packages/api/.ssh/config` or `sub/.git/HEAD`, that call is now refused and the refusal names the file; so is a command that reads one, such as `cat sub/.git/HEAD`. To let the file tools of a chat read a folder that has one of these names, add that folder itself: `/sandbox-add-read-dir sub/.git`. For the state of a nested repository, `git -C sub status` and `git -C sub log` run as before. Run any other command that needs the file in your own terminal.
