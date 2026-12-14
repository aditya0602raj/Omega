"""Package version for omega_client, resolved from the installed metadata or the source checkout."""
from __future__ import annotations

from importlib.metadata import PackageNotFoundError, version as _package_version
from pathlib import Path
import re


def _resolve_version() -> str:
    try:
        return _package_version("omega-client")
    except PackageNotFoundError:
        try:
            pyproject = Path(__file__).resolve().parents[2] / "pyproject.toml"
            match = re.search(r'^version\s*=\s*"([^"]+)"', pyproject.read_text(encoding="utf-8"), re.MULTILINE)
            if match:
                return match.group(1)
        except OSError:
            pass
        return "0.0.0"


__version__: str = _resolve_version()
