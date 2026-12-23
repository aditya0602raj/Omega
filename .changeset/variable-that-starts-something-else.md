---
"@omega/core": patch
"@omega/cli": patch
---

Changed: a command line that looks harmless but, through a variable, makes a program start or load something the line does not show now asks, such as `PATH=./x:$PATH git status` or `git status && HOME=x git log`. A program that runs your project's code anyway is not affected: `PATH=node_modules/.bin:$PATH eslint .`, `HOME=x npm test` and `cd api && PYTHONPATH=. python3 -m pytest` run as before. With another folder of your project in front of `PATH` (`PATH=./bin:$PATH npm test`) any program asks, because its own name may be a file of the project. A `PATH` with only `$PATH` and system folders (`PATH=$PATH:/usr/sbin`), a program that reads no such variable (`HOME=x ls`), and a value that starts nothing (`LESS=-R`) ask nothing either.

Upgrade: nothing to change in code that uses `@omega/core`, unless a sandbox has `commandApproval`: it now refuses such a line when nobody can approve it. This includes `HOME=$(mktemp -d) git status`. Leave the variable out, or allow the line in the policy (`allow`). `omega web` refuses such a line too, since it cannot ask.
