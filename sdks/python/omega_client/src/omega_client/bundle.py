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


# The same rules as packages/agent-server/src/deploy/bundle.ts, which is the source of truth.
_DIRECTORIES = {
    ".omega": "local-state", ".omega-artifacts": "local-state", "node_modules": "dependencies",
    ".venv": "dependencies", "venv": "dependencies", "__pycache__": "local-state", ".pytest_cache": "local-state",
    "dist": "local-state", ".next": "local-state", "coverage": "local-state",
    ".git": "version-control", ".hg": "version-control", ".svn": "version-control",
    "secrets": "secret", ".secrets": "secret", ".ssh": "secret", ".aws": "secret", ".kube": "secret",
}

_SECRET_NAMES = frozenset((
    ".npmrc", ".netrc", ".pypirc", ".htpasswd", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
    "credentials.json", "token.json", "secrets.json", "secrets.yaml", "secrets.yml",
    "kubeconfig", "kubeconfig.yaml", "kubeconfig.yml",
))

# JS /i (without /u) folds ASCII only; JS $ does not allow a final newline, so \Z stands for it.
_FOLD = re.IGNORECASE | re.ASCII
_CREDENTIALS_JSON = re.compile(r"^credentials[^/]*\.json\Z", _FOLD)
_SERVICE_ACCOUNT = re.compile(r"(?:^|[-_.])service[-_]?account(?:[-_.]|\Z)", _FOLD)
_TERRAFORM = (re.compile(r"\.tfstate(?:\.backup)?\Z", _FOLD), re.compile(r"\.tfvars(?:\.json)?\Z", _FOLD))
_KEY_FILE = re.compile(r"\.(pem|key|p12|pfx|jks|keystore)\Z", _FOLD)

# High-confidence literal secret shapes refused in bundled text files.
_CONTENT_SECRET_RULES = tuple((re.compile(pattern, flags), label) for pattern, flags, label in (
    (r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", re.ASCII, "an embedded private key"),
    (r"\bsk-(?:ant-|proj-|live-|test-)[A-Za-z0-9_-]{16,}", re.ASCII, "an API key"),
    (r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}", re.ASCII, "a live API key"),
    (r"\bwhsec_[A-Za-z0-9_-]{16,}", re.ASCII, "a webhook secret"),
    (r"\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}", re.ASCII, "a GitHub token"),
    (r"\bgithub_pat_[A-Za-z0-9_]{20,}", re.ASCII, "a GitHub personal access token"),
    (r"\bglpat-[A-Za-z0-9_-]{16,}", re.ASCII, "a GitLab token"),
    (r"\bhf_[A-Za-z0-9]{20,}", re.ASCII, "a Hugging Face token"),
    (r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", re.ASCII, "an AWS access key id"),
    (r"\bAIza[0-9A-Za-z_-]{35}\b", re.ASCII, "a Google API key"),
    (r"\bxox[baprs]-[A-Za-z0-9-]{16,}", re.ASCII, "a Slack token"),
    (r"\bnpm_[A-Za-z0-9]{36}\b", re.ASCII, "an npm token"),
    (r"\b(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?)://[^/\s:@]+:[^/\s@]+@", _FOLD,
     "a connection URI with an embedded password"),
))

_CONFIG_MAX_BYTES = 1024 * 1024


def file_exclusion(name):
    if name in (".DS_Store", "Thumbs.db"):
        return "os"
    lower = name.lower()
    if (lower in (".env", ".envrc") or lower.startswith(".env.")) and lower != ".env.example":
        return "secret"
    if lower == ".dev.vars" or lower.startswith(".dev.vars."):
        return "secret"
    if _CREDENTIALS_JSON.search(name) or lower in _SECRET_NAMES:
        return "secret"
    if re.search(r"\.json\Z", name, _FOLD) and _SERVICE_ACCOUNT.search(name[:-5]):
        return "secret"
    if any(pattern.search(name) for pattern in _TERRAFORM) or _KEY_FILE.search(name):
        return "secret"
    return None


def directory_exclusion(name):
    return _DIRECTORIES.get(name)


def _content_secret_problem(rel, content):
    lower = rel.rsplit("/", 1)[-1].lower()
    if lower == ".env.example" or lower.endswith(".sample") or lower.endswith(".template"):
        return None
    if not content or b"\0" in content[:8192]:
        return None
    text = content.decode("utf-8", errors="replace")
    for pattern, label in _CONTENT_SECRET_RULES:
        if pattern.search(text):
            return (f"Refusing to bundle {rel}: it appears to contain {label}. Remove the secret from project files "
                    "and pass it with --secret NAME or --env-file instead.")
    return None


def _glob_source(pattern):
    out, index = [], 0
    while index < len(pattern):
        char = pattern[index]
        if char == "*":
            if pattern[index + 1:index + 2] == "*":
                if pattern[index + 2:index + 3] == "/":
                    out.append("(?:.*/)?")
                    index += 2
                else:
                    out.append(".*")
                    index += 1
            else:
                out.append("[^/]*")
        elif char == "?":
            out.append("[^/]")
        elif char in ".+^$()|[]{}\\":
            out.append("\\" + char)
        else:
            out.append(char)
        index += 1
    return "".join(out)


def _js_trim(text):
    """String.prototype.trim(): Unicode whitespace plus the byte-order mark (U+FEFF)."""
    return text.strip().strip("\ufeff").strip()


def _parse_ignore_rules(raw):
    rules = []
    for raw_line in re.split(r"\r?\n", raw):
        line = _js_trim(raw_line)
        if not line or line.startswith("#"):
            continue
        negated = line.startswith("!")
        body = _js_trim(line[1:]) if negated else line
        if not body:
            continue
        dir_only = body.endswith("/")
        if dir_only:
            body = body.rstrip("/")
        anchored = body.startswith("/") or "/" in body
        body = body.lstrip("/")
        if not body:
            continue
        source = _glob_source(body)
        regex = re.compile(("^" if anchored else "(?:^|/)") + source + r"(?:/.*)?\Z")
        rules.append((negated, dir_only, regex))
    return rules


def _load_ignore_rules(root):
    """Rules from the project's .dockerignore and .omegaignore; an unreadable file adds none."""
    rules = []
    for filename in (".dockerignore", ".omegaignore"):
        path = os.path.join(root, filename)
        try:
            info = os.lstat(path)
        except OSError:
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_size > _CONFIG_MAX_BYTES:
            continue
        try:
            with open(path, "rb") as source:
                rules.extend(_parse_ignore_rules(source.read().decode("utf-8", errors="replace")))
        except (OSError, re.error):
            continue
    return rules


def _matches_ignore_rules(rules, rel, is_dir):
    ignored = False
    for negated, dir_only, regex in rules:
        if dir_only and not is_dir:
            if regex.search(rel) and "/" in rel:
                ignored = not negated
            continue
        if regex.search(rel):
            ignored = not negated
    return ignored


def _langgraph_env_file(root):
    """The project-relative dotenv file the root langgraph.json `env` string names, or None."""
    config = os.path.join(root, "langgraph.json")
    try:
        info = os.lstat(config)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode):
        return None
    try:
        if info.st_size > _CONFIG_MAX_BYTES:
            raise ValueError("too large")
        with open(config, "rb") as source:
            parsed = json.loads(source.read().decode("utf-8", errors="replace"))
    except (OSError, ValueError):
        raise BundleError("langgraph.json exists but cannot be read as JSON, so the bundle cannot tell which file is its "
                          "env file. Fix langgraph.json and deploy again.") from None
    setting = parsed.get("env") if isinstance(parsed, dict) else None
    if not isinstance(setting, str) or setting == "":
        return None
    try:
        relative = os.path.relpath(os.path.normpath(os.path.join(root, setting)), root)
    except ValueError:  # another drive on Windows: outside the project
        return None
    if relative in (".", "..") or relative.startswith(".." + os.sep) or os.path.isabs(relative):
        return None
    return relative.replace(os.sep, "/")


def _normalize_allowed(path):
    normalized = path.replace("\\", "/")
    if normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.lstrip("/")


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


def bundle_project(root, *, max_bytes=100 * 1024 * 1024, max_files=20000, allow_secret_files=()) -> ProjectBundle:
    """`allow_secret_files`: project-relative paths let past the content secret scan (`--allow-secret-file`)."""
    if isinstance(allow_secret_files, (str, bytes)):
        raise TypeError("allow_secret_files is a list of paths, not one string")
    absolute = os.path.abspath(root)
    entries: list[dict] = []
    excluded: list[tuple] = []
    total = 0
    dotenv_file = _langgraph_env_file(absolute)
    ignore_rules = _load_ignore_rules(absolute)
    ignore_has_negation = any(negated for negated, _, _ in ignore_rules)
    allowed = {_normalize_allowed(path) for path in allow_secret_files}

    def walk(directory, relative):
        nonlocal total
        for name in sorted(os.listdir(directory), key=lambda value: value.encode("utf-16-be", "surrogatepass")):
            full = os.path.join(directory, name)
            rel = f"{relative}/{name}" if relative else name
            info = os.lstat(full)
            if stat.S_ISLNK(info.st_mode):
                # A link named like an excluded directory is left out as that directory, unread.
                reason = directory_exclusion(name)
                if reason is not None:
                    excluded.append((rel + "/", reason))
                    continue
                raise BundleError(f"The project has a symbolic link, which a bundle does not follow: {rel}. Copy the file in instead.")
            if stat.S_ISDIR(info.st_mode):
                reason = directory_exclusion(name)
                if reason is None and not ignore_has_negation and ignore_rules and _matches_ignore_rules(ignore_rules, rel, True):
                    reason = "local-state"
                if reason is not None:
                    excluded.append((rel + "/", reason))
                else:
                    walk(full, rel)
                continue
            if not stat.S_ISREG(info.st_mode):
                raise BundleError(f"The project has {rel}, which is neither a file nor a directory.")
            reason = file_exclusion(name)
            if reason is None and rel == dotenv_file:
                reason = "secret"
            if reason is None and ignore_rules and _matches_ignore_rules(ignore_rules, rel, False):
                reason = "local-state"
            if reason is not None:
                excluded.append((rel, reason))
                continue
            # Read through the checked descriptor: a swap after lstat must not smuggle another file in.
            descriptor = os.open(full, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            with os.fdopen(descriptor, "rb") as source:
                opened = os.fstat(source.fileno())
                if not stat.S_ISREG(opened.st_mode) or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                    raise BundleError("A project file changed while bundling. Retry the deploy.")
                total += opened.st_size
                if total > max_bytes:
                    raise BundleError(f"The project is larger than {math.floor(max_bytes / 1024 / 1024 + 0.5)} MB without its excluded files; a bundle holds source, not data.")
                if len(entries) + 1 > max_files:
                    raise BundleError(f"The project has more than {max_files} files; a bundle holds source, not data.")
                content = source.read()
            problem = None if _normalize_allowed(rel) in allowed else _content_secret_problem(rel, content)
            if problem is not None:
                raise BundleError(problem)
            entries.append({"path": rel, "data": content, "executable": bool(opened.st_mode & 0o111)})

    walk(absolute, "")
    if not entries:
        raise BundleError(f"Nothing to bundle in {absolute}.")
    tar = write_tar(entries)
    gz = bytearray(gzip.compress(tar, compresslevel=9, mtime=0))
    gz[9] = 0xff
    archive = bytes(gz)
    return ProjectBundle(absolute, tuple((entry["path"], len(entry["data"]), entry["executable"]) for entry in entries),
                         tuple(excluded), archive, hashlib.sha256(archive).hexdigest(), hashlib.sha256(tar).hexdigest())
