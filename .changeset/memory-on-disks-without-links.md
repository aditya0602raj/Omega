---
"@omega/memory": patch
"@omega/cli": patch
---

Fixed: a memory file can be kept on a disk that has no symbolic links, such as a USB stick or an SD card with FAT, on Linux and macOS. Before, every save there ended with an error.
