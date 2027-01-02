"""The wheel build's license scan, notices and SBOM (scripts/third_party.py)."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType

import pytest

PYTHON = Path(__file__).resolve().parents[1]


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("third_party", PYTHON / "scripts" / "third_party.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["third_party"] = module
    spec.loader.exec_module(module)
    return module


third_party = _load()


def _package(root: Path, name: str, version: str, license_field: object, license_text: str | None) -> None:
    package = root / "node_modules" / name
    package.mkdir(parents=True)
    (package / "package.json").write_text(json.dumps({"name": name, "version": version, "license": license_field}))
    (package / "index.js").write_text("module.exports = 1;\n")
    if license_text is not None:
        (package / "LICENSE").write_text(license_text)


@pytest.fixture
def bundle(tmp_path: Path) -> Path:
    """A fake sdk/ with node_modules and the metafile tsup would write."""
    _package(tmp_path, "left-pad", "1.3.0", "MIT", "MIT License\nCopyright left-pad")
    _package(tmp_path, "@scope/tool", "2.0.0", {"type": "Apache-2.0"}, None)
    _package(tmp_path, "unused", "9.9.9", "GPL-3.0-only", None)
    inputs = {
        "node_modules/left-pad/index.js": {"bytesInOutput": 10},
        "node_modules/@scope/tool/index.js": {"bytesInOutput": 5},
        # Tree-shaken away: no bytes in the bundle, so not shipped.
        "node_modules/unused/index.js": {"bytesInOutput": 0},
        "src/driver/main.ts": {"bytesInOutput": 100},
    }
    meta = {"outputs": {"driver-dist/driver.mjs": {"inputs": inputs}}}
    (tmp_path / "metafile-esm.json").write_text(json.dumps(meta))
    return tmp_path


def test_lists_only_packages_with_code_in_the_bundle(bundle: Path) -> None:
    packages = third_party.bundled_packages(bundle / "metafile-esm.json", bundle)
    assert [(p.name, p.version, p.license) for p in packages] == [
        ("@scope/tool", "2.0.0", "Apache-2.0"),
        ("left-pad", "1.3.0", "MIT"),
    ]
    assert packages[0].purl == "pkg:npm/%40scope/tool@2.0.0"


@pytest.mark.parametrize(
    ("declared", "allowed"),
    [
        ("MIT", True),
        ("(MIT OR GPL-3.0-only)", True),
        ("Apache-2.0 AND MIT", True),
        ("MIT AND GPL-3.0-only", False),
        ("GPL-3.0-only", False),
        ("SEE LICENSE IN LICENSE", False),
        ("", False),
        # Grouping decides it: each of these requires GPL.
        ("(MIT OR Apache-2.0) AND GPL-3.0-only", False),
        ("GPL-3.0-only AND (MIT OR Apache-2.0)", False),
        ("MIT OR GPL-3.0-only AND ISC", True),
        ("(MIT OR GPL-3.0-only) AND ISC", True),
        ("MIT AND (ISC OR GPL-3.0-only)", True),
        ("GPL-3.0-only OR (MIT AND GPL-3.0-only)", False),
        # An expression it can't parse is refused, not guessed at.
        ("(MIT", False),
        ("MIT)", False),
        ("MIT OR", False),
        ("AND MIT", False),
        ("MIT ISC", False),
        ("MIT WITH Classpath-exception-2.0", False),
    ],
)
def test_license_scan(tmp_path: Path, declared: str, allowed: bool) -> None:
    package = third_party.Package("pkg", "1.0.0", declared, tmp_path)
    assert (third_party.license_problems([package]) == []) is allowed


def test_notices_put_node_first_and_fall_back_to_the_declared_license(bundle: Path) -> None:
    packages = third_party.bundled_packages(bundle / "metafile-esm.json", bundle)
    text = third_party.notices(packages, "24.22.3", "Node.js is licensed for use as follows:")
    assert text.index("Node.js 24.22.3") < text.index("@scope/tool 2.0.0") < text.index("left-pad 1.3.0")
    assert "Copyright left-pad" in text
    assert "Licensed under Apache-2.0; the package ships no license file." in text


def test_python_dependencies_follow_runtime_deps_only(tmp_path: Path) -> None:
    lock = tmp_path / "uv.lock"
    lock.write_text(
        """
[[package]]
name = "mcpjam"
version = "1.0.0"
dependencies = [{ name = "pydantic" }]
[package.dev-dependencies]
dev = [{ name = "pytest" }]

[[package]]
name = "pydantic"
version = "2.14.4"
dependencies = [{ name = "annotated-types" }]

[[package]]
name = "annotated-types"
version = "0.8.0"

[[package]]
name = "pytest"
version = "9.2.0"
"""
    )
    assert third_party.python_dependencies(lock) == [("annotated-types", "0.8.0"), ("pydantic", "2.14.4")]


def test_sbom_describes_node_npm_and_python_components(bundle: Path) -> None:
    packages = third_party.bundled_packages(bundle / "metafile-esm.json", bundle)
    document = third_party.sbom("1.0.0b1", "24.22.3", packages, [("pydantic", "2.14.4")])
    assert document["bomFormat"] == "CycloneDX" and document["specVersion"] == "1.5"
    assert document["metadata"]["component"]["purl"] == "pkg:pypi/mcpjam@1.0.0b1"
    purls = [component["purl"] for component in document["components"]]
    assert purls == [
        "pkg:generic/nodejs/node@24.22.3",
        "pkg:npm/%40scope/tool@2.0.0",
        "pkg:npm/left-pad@1.3.0",
        "pkg:pypi/pydantic@2.14.4",
    ]
