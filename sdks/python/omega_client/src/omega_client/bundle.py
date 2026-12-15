"""`archive` is gzip of the deterministic tar; `content_sha256` matches the JS bundler exactly.
`sha256` of the archive may differ from the JS client's (Node and CPython ship different zlib builds);
the control plane verifies both digests and keys idempotency on `content_sha256`, so the same tree still dedupes.
Feed `deployment_request(name, bundle.archive, bundle.content_sha256, ...)`.
"""
from dataclasses import dataclass
import gzip
import hashlib
import json
import math
import os
import re
import stat


class BundleError(Exception):
    pass


@dataclass(frozen=True)
class ProjectBundle:
    root: str
    files: tuple
    excluded: tuple
    archive: bytes
    sha256: str
    content_sha256: str


_DIRECTORIES = {
    ".omega": "local-state",
    ".omega-artifacts": "local-state",
    "node_modules": "dependencies",
    ".venv": "dependencies",
    "venv": "dependencies",
    "__pycache__": "local-state",
    ".pytest_cache": "local-state",
    "dist": "local-state",
    ".next": "local-state",
    "coverage": "local-state",
    ".git": "version-control",
    ".hg": "version-control",
    ".svn": "version-control",
    "secrets": "secret",
    ".secrets": "secret",
    ".ssh": "secret",
    ".aws": "secret",
    ".kube": "secret",
}

_EXACT_SECRET_NAMES = frozenset({
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".htpasswd",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "credentials.json",
    "token.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "kubeconfig",
    "kubeconfig.yaml",
    "kubeconfig.yml",
})


def _ascii_lower(value: str) -> str:
    return "".join(chr(ord(ch) + 32) if "A" <= ch <= "Z" else ch for ch in value)


def file_exclusion(name):
    if name in (".DS_Store", "Thumbs.db"):
        return "os"
    lower = _ascii_lower(name)
    if (lower == ".env" or lower == ".envrc" or lower.startswith(".env.")) and lower != ".env.example":
        return "secret"
    if lower == ".dev.vars" or lower.startswith(".dev.vars."):
        return "secret"
    # JS /i (without /u) folds ASCII only; \Z matches only end-of-string (not before a final newline).
    if re.search(r"^credentials[^/]*\.json\Z", name, re.IGNORECASE | re.ASCII) is not None:
        return "secret"
    if lower in _EXACT_SECRET_NAMES:
        return "secret"
    if (
        re.search(r"\.json\Z", name, re.IGNORECASE | re.ASCII) is not None
        and re.search(r"(?:^|[-_.])service[-_]?account(?:[-_.]|\Z)", name[:-5], re.IGNORECASE | re.ASCII) is not None
    ):
        return "secret"
    if (
        re.search(r"\.tfstate(?:\.backup)?\Z", name, re.IGNORECASE | re.ASCII) is not None
        or re.search(r"\.tfvars(?:\.json)?\Z", name, re.IGNORECASE | re.ASCII) is not None
    ):
        return "secret"
    if re.search(r"\.(pem|key|p12|pfx|jks|keystore)\Z", name, re.IGNORECASE | re.ASCII) is not None:
        return "secret"
    return None


def directory_exclusion(name):
    return _DIRECTORIES.get(name)


def is_excluded_from_bundle(relative_path):
    parts = [part for part in relative_path.split("/") if part not in ("", ".")]
    return (any(directory_exclusion(part) is not None for part in parts[:-1]) or
            bool(parts and (file_exclusion(parts[-1]) is not None or directory_exclusion(parts[-1]) is not None)))


def _split_path(path):
    if not path or path.startswith("/") or any(part in ("", ".", "..") for part in path.split("/")):
        raise BundleError(f"A bundle path must be relative and plain: {json.dumps(path, ensure_ascii=False)}")
    encoded = path.encode("utf-8")
    if len(encoded) <= 100:
        return encoded, b""
    for index, byte in enumerate(encoded):
        if byte == 47 and index <= 155 and len(encoded) - index - 1 <= 100:
            return encoded[index + 1:], encoded[:index]
    raise BundleError(f"A bundle path is too long for a tar header (255 bytes, a file name 100): {path}")


def _octal(block, offset, length, value):
    digits = format(value, "o")
    if len(digits) > length - 1:
        raise BundleError(f"A tar field cannot hold {value}")
    block[offset:offset + length] = (digits.rjust(length - 1, "0") + "\0").encode("ascii")


def write_tar(entries):
    """Write mappings with path (str), data (bytes), executable (bool), in the given order."""
    parts = []
    for entry in entries:
        name, prefix = _split_path(entry["path"])
        data = entry["data"]
        block = bytearray(512)
        block[:len(name)] = name
        for offset, length, value in ((100, 8, 0o755 if entry["executable"] else 0o644),
                                      (108, 8, 0), (116, 8, 0), (124, 12, len(data)), (136, 12, 0)):
            _octal(block, offset, length, value)
        block[148:156] = b" " * 8
        block[156] = 0x30
        block[257:265] = b"ustar\x0000"
        block[345:345 + len(prefix)] = prefix
        block[148:156] = f"{sum(block):06o}\0 ".encode("ascii")
        parts.extend((bytes(block), data, b"\0" * ((-len(data)) % 512)))
    return b"".join(parts) + b"\0" * 1024


def bundle_project(root, *, max_bytes=100 * 1024 * 1024, max_files=20000) -> ProjectBundle:
    absolute = os.path.abspath(root)
    entries: list[dict] = []
    excluded: list[tuple] = []
    total = 0

    def walk(directory, relative):
        nonlocal total
        for name in sorted(os.listdir(directory), key=lambda value: value.encode("utf-16-be", "surrogatepass")):
            full = os.path.join(directory, name)
            rel = f"{relative}/{name}" if relative else name
            info = os.lstat(full)
            if stat.S_ISLNK(info.st_mode):
                excluded_dir_reason = directory_exclusion(name)
                if excluded_dir_reason is not None:
                    excluded.append((rel + "/", excluded_dir_reason))
                    continue
                raise BundleError(f"The project has a symbolic link, which a bundle does not follow: {rel}. Copy the file in instead.")
            if stat.S_ISDIR(info.st_mode):
                reason = directory_exclusion(name)
                if reason is not None:
                    excluded.append((rel + "/", reason))
                else:
                    walk(full, rel)
                continue
            if not stat.S_ISREG(info.st_mode):
                raise BundleError(f"The project has {rel}, which is neither a file nor a directory.")
            reason = file_exclusion(name)
            if reason is not None:
                excluded.append((rel, reason))
                continue
            total += info.st_size
            if total > max_bytes:
                raise BundleError(f"The project is larger than {math.floor(max_bytes / 1024 / 1024 + 0.5)} MB without its excluded files; a bundle holds source, not data.")
            if len(entries) + 1 > max_files:
                raise BundleError(f"The project has more than {max_files} files; a bundle holds source, not data.")
            with open(full, "rb") as source:
                entries.append({"path": rel, "data": source.read(), "executable": bool(info.st_mode & 0o111)})

    walk(absolute, "")
    if not entries:
        raise BundleError(f"Nothing to bundle in {absolute}.")
    tar = write_tar(entries)
    gz = bytearray(gzip.compress(tar, compresslevel=9, mtime=0))
    gz[9] = 0xff
    archive = bytes(gz)
    return ProjectBundle(absolute, tuple((entry["path"], len(entry["data"]), entry["executable"]) for entry in entries),
                         tuple(excluded), archive, hashlib.sha256(archive).hexdigest(), hashlib.sha256(tar).hexdigest())
