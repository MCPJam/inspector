"""Hatch metadata hook: the package version comes from ``package.json``.

Changesets versions the private npm workspace ``@mcpjam/python``; this turns
its npm form into PEP 440 (``1.0.0-beta.1`` becomes ``1.0.0b1``).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from hatchling.metadata.plugin.interface import MetadataHookInterface

_PRE = {"alpha": "a", "beta": "b", "rc": "rc"}


def pep440(version: str) -> str:
    match = re.fullmatch(r"(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?", version)
    if match is None:
        raise ValueError(f"package.json version {version!r} has no PEP 440 form")
    base, pre, number = match.groups()
    return f"{base}{_PRE[pre]}{number}" if pre else base


class CustomMetadataHook(MetadataHookInterface):
    def update(self, metadata: dict[str, Any]) -> None:
        package = json.loads((Path(self.root) / "package.json").read_text())
        metadata["version"] = pep440(package["version"])
