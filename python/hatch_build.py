"""Hatch hooks.

- The package version comes from ``package.json``. Changesets versions the
  private npm workspace ``@mcpjam/python``; the metadata hook turns its npm
  form into PEP 440 (``1.0.0-beta.1`` becomes ``1.0.0b1``).
- A platform wheel carries Node and the driver in ``mcpjam/_driver``, which
  ``scripts/build_wheels.py`` stages. With ``MCPJAM_WHEEL_PLATFORM`` set, the
  build hook includes that directory and tags the wheel for the platform.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface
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
        package = json.loads((Path(self.root) / "package.json").read_text(encoding="utf-8"))
        metadata["version"] = pep440(package["version"])


#: Files a platform wheel's ``mcpjam/_driver`` must hold.
BUNDLE = ("driver.mjs", "NODE_VERSION", "ENGINE_VERSION", "THIRD_PARTY_NOTICES")


class CustomBuildHook(BuildHookInterface[Any]):
    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        platform = os.environ.get("MCPJAM_WHEEL_PLATFORM")
        if self.target_name != "wheel" or not platform:
            return
        bundled = Path(self.root) / "src" / "mcpjam" / "_driver"
        node = bundled / "node" / ("node.exe" if platform.startswith("win") else "bin/node")
        missing = [str(path) for path in [*(bundled / name for name in BUNDLE), node] if not path.is_file()]
        if missing:
            raise RuntimeError(f"Stage the bundle with scripts/build_wheels.py first; missing {', '.join(missing)}.")
        build_data["pure_python"] = False
        build_data["tag"] = f"py3-none-{platform}"
        build_data["force_include"][str(bundled)] = "mcpjam/_driver"
