---
"@omega/memory": patch
---

Fixed: `FileMemoryStore` can write on Windows without Developer Mode or an elevated process. Every put, update and delete takes a lease that was always a symbolic link, which Windows refuses there, so each one failed with `EPERM: operation not permitted, symlink '…' -> '….selection-dispatch.lock'`. When Windows refuses the symbolic link, the lease is now a directory junction, which needs no privilege. Other platforms are unchanged.
