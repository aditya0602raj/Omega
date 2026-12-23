---
"@omega/cli": patch
---
Changed: a tool your team wrote in the full-screen terminal can no longer read `.env`, `secrets/` and any `.ssh` folder in the project, or the credential stores of your home folder and `~/.omega` when the home folder is the project. The read fails with an error that names the closed path. Before, such a tool could read every file of the project folder.
Upgrade: if a tool your team wrote needs one of these files, start Omega with its name in `OMEGA_SHELL_KERNEL_READABLE`, such as `OMEGA_SHELL_KERNEL_READABLE=.env`. A home store is named by its full path, as the error shows it.
