---
"@omega/memory": patch
---

Fixed: erasing from a media vault (`FileSystemMediaVault`) no longer reports success while the file is still there and a file of another user is gone, when the vault's directory changes places with another one. The vault now belongs to the root directory it was opened in and to the folder each tenant had when the vault first used it. A call that finds another directory in place of one of them, or a tenant folder whose files name another tenant, is refused with `MEM_STORE_FILE_REFUSED` before it reads, writes or erases anything; move the directory back, or open the vault again to use the one that is there now. A vault root or a tenant folder that is a link still works, and a root or folder that was removed is made again by the next `put`.

An evaluation cache (`JsonlContentCache`) stays in the directory it was opened in too: a `flush` is refused in any other one, and the lines it could not write are kept for the next `flush`. The rewrite of a read log during an erase now checks its new file before a byte is written, as every other write of a read log, a vector cache or a service log does.

On Linux every read, write and erase of a vault goes through a handle on its folder. On macOS, Windows and a Linux host without `/proc/self/fd`, Node can name files by path only, so a swap that happens inside one file system call, or a swap back and forth around the checks, can still reach the other directory: it can leave an empty file there, replace or remove a file of the same name, and in rare cases read or add data. An erase whose file is still there afterwards, or whose directory moved, is an error there and not a success. A swap that finished before the call is refused on every platform.
