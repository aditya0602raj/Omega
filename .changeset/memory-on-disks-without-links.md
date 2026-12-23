---
"@omega/memory": patch
"@omega/cli": patch
---

Fixed: a memory file can be kept on a disk that has no symbolic links, such as a USB stick or an SD card with FAT, on Linux. Before, a save there ended with an error or, in 1.9.4, the memory could not be opened at the next start.

Many systems open such a disk so that all users of the computer can read its files. Omega then does not make a key file there, saves nothing, and names what to do: keep the memory on another disk, or give its key in `OMEGA_MEMORY_FILE_KEY`.
