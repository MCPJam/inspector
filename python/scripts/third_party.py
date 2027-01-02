"""What a platform wheel carries from other people, for build_wheels.py.

- ``bundled_packages`` reads the driver build's esbuild metafile
  (``sdk/driver-dist/metafile-esm.json``) and lists the npm packages whose
  code is inside ``driver.mjs``, with the license each declares.
- ``license_problems`` checks them against ``ALLOWED_LICENSES``; the build
  stops on any problem, so nothing ships under a license nobody reviewed.
- ``notices`` writes ``THIRD_PARTY_NOTICES``: Node's license, then every
  bundled package with its license text.
- ``sbom`` writes a CycloneDX 1.5 SBOM of the wheel: the bundled Node, the
  npm packages in the driver and mcpjam's Python dependencies from
  ``uv.lock``.
"""

from __future__ import annotations

import json
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

#: SPDX ids a bundled package may use. Adding one is a reviewed change.
ALLOWED_LICENSES = frozenset(
    {"MIT", "MIT-0", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0", "CC0-1.0"}
)
_LICENSE_FILES = ("LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "LICENCE.md", "COPYING", "license", "license.md")


@dataclass(frozen=True)
class Package:
    name: str
    version: str
    license: str
    root: Path

    @property
    def purl(self) -> str:
        return f"pkg:npm/{self.name.replace('@', '%40')}@{self.version}"


def _declared_license(data: dict[str, Any]) -> str:
    declared = data.get("license")
    if isinstance(declared, dict):
        declared = declared.get("type")
    if isinstance(declared, str):
        return declared
    legacy = data.get("licenses")
    if isinstance(legacy, list) and legacy:
        types = [str(entry.get("type")) for entry in legacy if isinstance(entry, dict)]
        return " OR ".join(types)
    return ""


def bundled_packages(metafile: Path, base: Path) -> list[Package]:
    """The npm packages with code in the bundle, by name and version. Paths in
    the metafile are relative to ``base``, the directory tsup ran in."""
    meta = json.loads(metafile.read_text(encoding="utf-8"))
    [output] = [value for key, value in meta["outputs"].items() if key.endswith(".mjs")]
    roots: dict[Path, str] = {}
    for path, contribution in output["inputs"].items():
        match = re.search(r"^(.*node_modules/)((?:@[^/]+/)?[^/]+)/", path)
        if match and contribution.get("bytesInOutput", 0) > 0:
            roots.setdefault(base / (match.group(1) + match.group(2)), match.group(2))
    packages: dict[tuple[str, str], Package] = {}
    for root, name in roots.items():
        data = json.loads((root / "package.json").read_text(encoding="utf-8"))
        version = str(data.get("version", ""))
        packages.setdefault((name, version), Package(name, version, _declared_license(data), root))
    return sorted(packages.values(), key=lambda package: (package.name, package.version))


def _allowed(expression: str) -> bool:
    """An SPDX expression is allowed when, with each license id checked against
    ``ALLOWED_LICENSES``, it comes out true: every AND term must be allowed and
    at least one OR choice, AND binding tighter than OR and parentheses
    grouping. One it can't parse (unbalanced parentheses, a dangling operator,
    ``WITH``) is refused, as is an empty one."""
    tokens = re.findall(r"\(|\)|[^\s()]+", expression)
    position = 0

    def peek() -> str | None:
        return tokens[position] if position < len(tokens) else None

    def advance() -> str:
        nonlocal position
        if position >= len(tokens):
            raise ValueError("expression ended early")
        position += 1
        return tokens[position - 1]

    def atom() -> bool:
        token = advance()
        if token == "(":
            value = either()
            if advance() != ")":
                raise ValueError("expected a closing parenthesis")
            return value
        if token in (")", "AND", "OR", "WITH"):
            raise ValueError(f"unexpected {token}")
        return token in ALLOWED_LICENSES

    def both() -> bool:
        value = atom()
        while peek() == "AND":
            advance()
            value = atom() and value  # parse the right side first, so a syntax error is never skipped
        return value

    def either() -> bool:
        value = both()
        while peek() == "OR":
            advance()
            value = both() or value
        return value

    try:
        value = either()
    except ValueError:
        return False
    return value and position == len(tokens)


def license_problems(packages: list[Package]) -> list[str]:
    """One line per package whose declared license isn't allowed or is missing."""
    return [
        f"{package.name}@{package.version}: {package.license or 'no license declared'}"
        for package in packages
        if not _allowed(package.license)
    ]


def _license_text(root: Path) -> str | None:
    for name in _LICENSE_FILES:
        candidate = root / name
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8", errors="replace").strip()
    return None


def notices(packages: list[Package], node_version: str, node_license: str) -> str:
    """``THIRD_PARTY_NOTICES``: Node first, then each bundled npm package."""
    rule = "=" * 78
    parts = [
        "Third-party software in this mcpjam wheel",
        "",
        "mcpjam bundles Node.js and a driver built from @mcpjam/sdk (MIT). The",
        "driver contains the npm packages listed below, under their own licenses.",
        "",
        rule,
        f"Node.js {node_version}",
        rule,
        node_license.strip(),
    ]
    for package in packages:
        text = _license_text(package.root)
        parts += [
            "",
            rule,
            f"{package.name} {package.version} ({package.license})",
            rule,
            text if text is not None else f"Licensed under {package.license}; the package ships no license file.",
        ]
    return "\n".join(parts) + "\n"


def python_dependencies(lock: Path, root: str = "mcpjam") -> list[tuple[str, str]]:
    """mcpjam's runtime dependencies from ``uv.lock``, transitively, as
    (name, version). Dev dependencies are left out."""
    packages = {entry["name"]: entry for entry in tomllib.loads(lock.read_text(encoding="utf-8"))["package"]}
    seen: dict[str, str] = {}
    pending = [dep["name"] for dep in packages[root].get("dependencies", [])]
    while pending:
        name = pending.pop()
        if name in seen or name not in packages:
            continue
        seen[name] = str(packages[name].get("version", ""))
        pending += [dep["name"] for dep in packages[name].get("dependencies", [])]
    return sorted(seen.items())


def sbom(
    version: str, node_version: str, packages: list[Package], python_deps: list[tuple[str, str]]
) -> dict[str, Any]:
    """A CycloneDX 1.5 document for one mcpjam version's wheels."""
    components: list[dict[str, Any]] = [
        {
            "type": "platform",
            "name": "node",
            "version": node_version,
            "purl": f"pkg:generic/nodejs/node@{node_version}",
            "licenses": [{"license": {"name": "Node.js license (MIT and bundled third-party licenses)"}}],
        }
    ]
    components += [
        {
            "type": "library",
            "name": package.name,
            "version": package.version,
            "purl": package.purl,
            **({"licenses": [{"expression": package.license}]} if package.license else {}),
        }
        for package in packages
    ]
    components += [
        {"type": "library", "name": name, "version": dep_version, "purl": f"pkg:pypi/{name}@{dep_version}"}
        for name, dep_version in python_deps
    ]
    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "version": 1,
        "metadata": {
            "component": {
                "type": "library",
                "name": "mcpjam",
                "version": version,
                "purl": f"pkg:pypi/mcpjam@{version}",
                "licenses": [{"license": {"id": "MIT"}}],
            }
        },
        "components": components,
    }
