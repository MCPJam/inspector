"""Finds the driver bundle and the Node that runs it.

A platform wheel ships both under ``mcpjam/_driver``. The source package ships
neither; it uses ``MCPJAM_NODE_PATH`` and ``MCPJAM_DRIVER_PATH``, and refuses a
Node older than the major it was built for.
"""

from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import sys
from pathlib import Path

from .errors import DriverNotFoundError, NodeVersionError

_PACKAGE = Path(__file__).resolve().parent.parent
_BUNDLED = _PACKAGE / "_driver"

#: The oldest systems the bundled Node runs on. The manylinux_2_28 tag keeps
#: older glibc from installing a wheel; no macOS tag can say 13.5.
GLIBC_FLOOR = (2, 28)
MACOS_FLOOR = (13, 5)


def driver_path() -> Path:
    """The driver bundle: ``MCPJAM_DRIVER_PATH``, else the one in the wheel."""
    override = os.environ.get("MCPJAM_DRIVER_PATH")
    path = Path(override) if override else _BUNDLED / "driver.mjs"
    if not path.is_file():
        raise DriverNotFoundError(
            f"The mcpjam driver isn't at {path}. Install a platform wheel of mcpjam, "
            "or set MCPJAM_DRIVER_PATH to a driver.mjs built with `npm run build:driver -w @mcpjam/sdk`."
        )
    return path


def engine_version() -> str:
    """The ``@mcpjam/sdk`` version the driver was built from."""
    for candidate in (_BUNDLED / "ENGINE_VERSION", _PACKAGE.parent.parent.parent / "sdk" / "package.json"):
        if candidate.name == "ENGINE_VERSION" and candidate.is_file():
            return candidate.read_text(encoding="utf-8").strip()
        if candidate.is_file():
            return str(json.loads(candidate.read_text(encoding="utf-8"))["version"])
    return "0.0.0"


def required_node_major() -> int:
    """The Node major the driver was built and tested with."""
    for candidate in (_BUNDLED / "NODE_VERSION", _PACKAGE.parent.parent / ".node-version"):
        if candidate.is_file():
            return int(candidate.read_text(encoding="utf-8").strip().lstrip("v").split(".")[0])
    return 24


def node_path() -> Path:
    """The Node to run: ``MCPJAM_NODE_PATH`` (version-checked), else the bundled one."""
    override = os.environ.get("MCPJAM_NODE_PATH")
    if override:
        path = Path(override)
        check_node_version(path)
        return path
    name = "node.exe" if sys.platform == "win32" else "bin/node"
    bundled = _BUNDLED / "node" / name
    if bundled.is_file():
        return bundled
    raise DriverNotFoundError(
        "This mcpjam install has no bundled Node (the source package doesn't carry one). "
        f"Set MCPJAM_NODE_PATH to a Node {required_node_major()} or newer, or install a platform wheel."
    )


def check_node_version(path: Path) -> None:
    """Raises ``NodeVersionError`` when ``path`` is older than the required major."""
    required = required_node_major()
    try:
        output = subprocess.run([str(path), "--version"], capture_output=True, text=True, timeout=30, check=True).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise DriverNotFoundError(f"MCPJAM_NODE_PATH={path} couldn't be run: {error}") from error
    match = re.match(r"v?(\d+)\.", output.strip())
    if match is None or int(match.group(1)) < required:
        raise NodeVersionError(
            f"MCPJAM_NODE_PATH points at Node {output.strip() or 'of unknown version'}, but mcpjam needs "
            f"Node {required} or newer. Install Node {required}, or unset MCPJAM_NODE_PATH on a platform wheel."
        )


def uses_bundled_node() -> bool:
    """Whether ``node_path`` picks the wheel's Node rather than ``MCPJAM_NODE_PATH``."""
    return not os.environ.get("MCPJAM_NODE_PATH")


def _version(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", text)[:2])


def node_floor(system: str | None = None, release: str | None = None) -> str | None:
    """Why the bundled Node can't run on this system, or ``None`` when the
    system meets its floor. ``release`` is the glibc or macOS version, read
    from this system when left out."""
    system = sys.platform if system is None else system
    if system.startswith("linux"):
        found = platform.libc_ver()[1] if release is None else release
        if not found:
            return "The bundled Node needs glibc 2.28 or newer, and this system has no glibc."
        if _version(found) < GLIBC_FLOOR:
            return f"The bundled Node needs glibc 2.28 or newer, and this system has glibc {found}."
        return None
    if system == "darwin":
        found = platform.mac_ver()[0] if release is None else release
        if found and _version(found) < MACOS_FLOOR:
            return f"The bundled Node needs macOS 13.5 or newer, and this is macOS {found}."
    return None
