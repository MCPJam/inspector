"""The wheel build's checks, the build hook, and the runtime's Node floor.

The checksum tests sign a list with a key made for the test, so they need
GnuPG (``gpg`` and ``gpgv``), which Linux runners have.
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

import mcpjam
from mcpjam._runtime import driver as driver_module
from mcpjam._runtime import locate

PYTHON = Path(__file__).resolve().parents[1]
HASH_A = "a" * 64
HASH_B = "b" * 64
NODE_TAR = "node-v24.22.3-linux-x64.tar.xz"


def _load(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# build_wheels.py imports its sibling third_party.py, as it does when run as a script.
sys.path.insert(0, str(PYTHON / "scripts"))
build_wheels = _load("build_wheels", PYTHON / "scripts" / "build_wheels.py")

# build_wheels.py runs on the Linux build job. On Windows, `gpg` is usually
# Git for Windows' MSYS build, which can't take a native path as --homedir.
needs_gpg = pytest.mark.skipif(
    sys.platform == "win32" or shutil.which("gpg") is None or shutil.which("gpgv") is None,
    reason="needs GnuPG on Linux or macOS, where the wheel build runs",
)


@pytest.fixture
def signer() -> Iterator[dict[str, Any]]:
    """A throwaway signing key: ``sign(text)`` returns a clearsigned file and
    ``keyring`` holds the public key, as the release team's keyring would."""
    # A short home keeps gpg-agent's socket path under the OS limit.
    home = Path(tempfile.mkdtemp(prefix="gpg"))
    base = ["gpg", "--batch", "--homedir", str(home), "--pinentry-mode", "loopback", "--passphrase", ""]
    subprocess.run(
        [*base, "--quick-gen-key", "Fixture <fixture@example.invalid>", "ed25519", "sign", "never"],
        check=True,
        capture_output=True,
    )
    keyring = home / "keyring.gpg"
    subprocess.run([*base, "--export", "--output", str(keyring)], check=True, capture_output=True)

    def sign(text: str) -> Path:
        plain, signed = home / "plain.txt", home / "SHASUMS256.txt.asc"
        plain.write_text(text)
        signed.unlink(missing_ok=True)
        subprocess.run([*base, "--clearsign", "--output", str(signed), str(plain)], check=True, capture_output=True)
        return signed

    yield {"sign": sign, "keyring": keyring}
    subprocess.run(["gpgconf", "--homedir", str(home), "--kill", "gpg-agent"], check=False, capture_output=True)
    shutil.rmtree(home, ignore_errors=True)


@needs_gpg
def test_signed_list_parses(signer: dict[str, Any]) -> None:
    signed = signer["sign"](f"{HASH_A}  {NODE_TAR}\n")
    assert build_wheels.parse_sums(build_wheels.verified_text(signed, signer["keyring"])) == {NODE_TAR: HASH_A}


@needs_gpg
def test_line_appended_after_the_signature_is_ignored(signer: dict[str, Any]) -> None:
    signed = signer["sign"](f"{HASH_A}  {NODE_TAR}\n")
    signed.write_text(signed.read_text() + f"{HASH_B}  {NODE_TAR}\n")
    # gpgv still accepts the file; only the signed block counts.
    sums = build_wheels.parse_sums(build_wheels.verified_text(signed, signer["keyring"]))
    assert sums == {NODE_TAR: HASH_A}


@needs_gpg
def test_edited_signed_block_is_refused(signer: dict[str, Any]) -> None:
    signed = signer["sign"](f"{HASH_A}  {NODE_TAR}\n")
    signed.write_text(signed.read_text().replace(HASH_A, HASH_B))
    with pytest.raises(SystemExit, match="gpgv refused"):
        build_wheels.verified_text(signed, signer["keyring"])


def test_a_name_listed_twice_is_refused() -> None:
    with pytest.raises(SystemExit, match="twice"):
        build_wheels.parse_sums(f"{HASH_A}  {NODE_TAR}\n{HASH_B}  {NODE_TAR}\n")


def test_the_keyring_is_pinned_to_a_commit() -> None:
    assert len(build_wheels.RELEASE_KEYS_COMMIT) == 40
    assert build_wheels.RELEASE_KEYS_COMMIT in build_wheels.KEYRING_URL
    assert "HEAD" not in build_wheels.KEYRING_URL


@pytest.fixture
def package(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A fake checkout: ``python/src/mcpjam`` with an empty ``_driver``."""
    package_dir = tmp_path / "python" / "src" / "mcpjam"
    (package_dir / "_driver").mkdir(parents=True)
    monkeypatch.setattr(locate, "_PACKAGE", package_dir)
    monkeypatch.setattr(locate, "_BUNDLED", package_dir / "_driver")
    return package_dir


def test_engine_version_prefers_the_bundled_file(package: Path) -> None:
    (package / "_driver" / "ENGINE_VERSION").write_text("2.3.4\n")
    (package.parents[2] / "sdk").mkdir()
    (package.parents[2] / "sdk" / "package.json").write_text(json.dumps({"version": "9.9.9"}))
    assert locate.engine_version() == "2.3.4"


def test_engine_version_reads_the_checkout(package: Path) -> None:
    (package.parents[2] / "sdk").mkdir()
    (package.parents[2] / "sdk" / "package.json").write_text(json.dumps({"version": "1.2.3"}))
    assert locate.engine_version() == "1.2.3"


def test_engine_version_reads_a_utf8_package_json_on_any_platform(package: Path) -> None:
    # "\u201d" is UTF-8 e2 80 9d; Windows' default cp1252 can't decode 0x9d.
    (package.parents[2] / "sdk").mkdir()
    text = json.dumps({"version": "1.2.3", "description": "the \u201cengine\u201d"}, ensure_ascii=False)
    (package.parents[2] / "sdk" / "package.json").write_bytes(text.encode("utf-8"))
    assert locate.engine_version() == "1.2.3"


def test_engine_version_falls_back(package: Path) -> None:
    assert locate.engine_version() == "0.0.0"


def _hook(root: Path) -> Any:
    hatch_build = _load("hatch_build", PYTHON / "hatch_build.py")
    return hatch_build.CustomBuildHook(str(root), {}, None, None, str(root), "wheel")


def test_build_hook_refuses_a_platform_wheel_without_the_bundle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MCPJAM_WHEEL_PLATFORM", "win_amd64")
    with pytest.raises(RuntimeError, match="Stage the bundle") as raised:
        _hook(tmp_path).initialize("1.0.0", {"force_include": {}})
    message = str(raised.value)
    assert "driver.mjs" in message and "node.exe" in message and "THIRD_PARTY_NOTICES" in message


def test_build_hook_tags_a_staged_platform_wheel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bundled = tmp_path / "src" / "mcpjam" / "_driver"
    (bundled / "node" / "bin").mkdir(parents=True)
    for name in ("driver.mjs", "NODE_VERSION", "ENGINE_VERSION", "THIRD_PARTY_NOTICES", "node/bin/node"):
        (bundled / name).write_text("x")
    monkeypatch.setenv("MCPJAM_WHEEL_PLATFORM", "manylinux_2_28_x86_64")
    build_data: dict[str, Any] = {"force_include": {}}
    _hook(tmp_path).initialize("1.0.0", build_data)
    assert build_data["tag"] == "py3-none-manylinux_2_28_x86_64"
    assert build_data["pure_python"] is False
    assert build_data["force_include"] == {str(bundled): "mcpjam/_driver"}


@pytest.mark.parametrize(
    ("system", "release", "floor"),
    [
        ("linux", "2.17", "glibc 2.28 or newer, and this system has glibc 2.17"),
        ("linux", "", "glibc 2.28 or newer, and this system has no glibc"),
        ("linux", "2.28", None),
        ("linux", "2.39", None),
        ("darwin", "13.4.1", "macOS 13.5 or newer, and this is macOS 13.4.1"),
        ("darwin", "13.5", None),
        ("darwin", "15.1", None),
        ("win32", "10", None),
    ],
)
def test_node_floor(system: str, release: str, floor: str | None) -> None:
    found = locate.node_floor(system, release)
    assert found is None if floor is None else floor in (found or "")


@pytest.fixture
def broken_bundled_node(package: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A wheel whose bundled Node exits at once, as Node does on a system
    older than its floor."""
    node = package / "_driver" / "node" / "bin" / "node"
    node.parent.mkdir(parents=True)
    node.write_text("#!/bin/sh\necho \"node: version 'GLIBC_2.28' not found\" >&2\nexit 1\n")
    node.chmod(0o755)
    (package / "_driver" / "driver.mjs").write_text("")
    monkeypatch.delenv("MCPJAM_NODE_PATH")
    monkeypatch.delenv("MCPJAM_DRIVER_PATH")


@pytest.mark.skipif(sys.platform == "win32", reason="the fake Node is a shell script")
@pytest.mark.usefixtures("broken_bundled_node")
def test_bundled_node_below_the_floor_names_it(monkeypatch: pytest.MonkeyPatch) -> None:
    floor = "The bundled Node needs glibc 2.28 or newer, and this system has glibc 2.17."
    monkeypatch.setattr(driver_module, "node_floor", lambda: floor)
    with pytest.raises(mcpjam.NodeStartError) as raised:
        driver_module.Driver.start_sync()
    message = str(raised.value)
    assert floor in message and "MCPJAM_NODE_PATH" in message and "GLIBC_2.28" in message


@pytest.mark.skipif(sys.platform == "win32", reason="the fake Node is a shell script")
@pytest.mark.usefixtures("broken_bundled_node")
def test_bundled_node_on_a_supported_system_keeps_its_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(driver_module, "node_floor", lambda: None)
    with pytest.raises(mcpjam.DriverExitedError, match="exited with code 1"):
        driver_module.Driver.start_sync()


def test_notices_round_trip_as_utf8_on_any_platform(tmp_path: Path) -> None:
    # "\u201d" is UTF-8 e2 80 9d; Windows' default cp1252 can't decode 0x9d.
    smoke_wheel = _load("smoke_wheel", PYTHON / "scripts" / "smoke_wheel.py")
    root = tmp_path / "quoted"
    root.mkdir()
    (root / "LICENSE").write_bytes("Use it \u201cas is\u201d.\n".encode())
    package = build_wheels.Package("quoted", "1.0.0", "MIT", root)
    build_wheels.write_notices(tmp_path, [package], "24.22.3", "Node\u2019s license\n")
    assert "\u201cas is\u201d" in (tmp_path / "THIRD_PARTY_NOTICES").read_bytes().decode("utf-8")
    assert smoke_wheel.notices_credit_node(tmp_path, "24.22.3")
