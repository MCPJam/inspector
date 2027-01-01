"""The wheel build's checks, the build hook, and the runtime's Node floor.

The checksum tests sign a list with a key made for the test, so they need
GnuPG (``gpg`` and ``gpgv``), which Linux runners have.
"""

from __future__ import annotations

import asyncio
import http.client
import importlib.util
import io
import json
import shutil
import ssl
import subprocess
import sys
import tempfile
import urllib.error
from collections.abc import Iterator
from email.message import Message
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

import mcpjam
from mcpjam._runtime import driver as driver_module
from mcpjam._runtime import locate

PYTHON = Path(__file__).resolve().parents[1]
HASH_A = "a" * 64
HASH_B = "b" * 64
NODE_TAR = "node-v24.22.3-linux-x64.tar.xz"
FILE_URL = "https://example.invalid/file"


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


class FakeNetwork:
    """Gives ``fetch`` the prepared ``answers`` in order, and records its waits."""

    def __init__(self) -> None:
        self.answers: list[bytes | Exception] = []
        self.requested: list[str] = []
        self.waits: list[float] = []

    def urlopen(self, url: str, timeout: float) -> io.BytesIO:
        self.requested.append(url)
        answer = self.answers.pop(0)
        if isinstance(answer, urllib.error.URLError):
            raise answer
        return FakeResponse(answer)


class FakeResponse(io.BytesIO):
    """A body, or a connection that breaks while the body is read."""

    def __init__(self, answer: bytes | Exception) -> None:
        super().__init__(answer if isinstance(answer, bytes) else b"")
        self.error = answer if isinstance(answer, Exception) else None

    def read(self, size: int | None = -1) -> bytes:
        if self.error is not None:
            raise self.error
        return super().read(size)


@pytest.fixture
def network(monkeypatch: pytest.MonkeyPatch) -> FakeNetwork:
    fake = FakeNetwork()
    monkeypatch.setattr(build_wheels.urllib.request, "urlopen", fake.urlopen)
    # Replaces the script's `time` only: the driver's threads keep the real one.
    monkeypatch.setattr(build_wheels, "time", SimpleNamespace(sleep=fake.waits.append))
    return fake


def _http_error(status: int, reason: str = "Refused") -> urllib.error.HTTPError:
    return urllib.error.HTTPError(FILE_URL, status, reason, Message(), None)


def test_fetch_succeeds_after_a_503(network: FakeNetwork, capsys: pytest.CaptureFixture[str]) -> None:
    network.answers = [_http_error(503, "Backend.max_conn reached"), b"body"]
    assert build_wheels.fetch(FILE_URL) == b"body"
    assert network.requested == [FILE_URL, FILE_URL]
    [line] = capsys.readouterr().err.splitlines()
    assert FILE_URL in line and "HTTP Error 503: Backend.max_conn reached" in line


@pytest.mark.parametrize(
    "error",
    [
        *(_http_error(status) for status in (429, 500, 502, 503, 504)),
        urllib.error.URLError(ConnectionRefusedError(111, "Connection refused")),
        urllib.error.URLError(TimeoutError("timed out")),
        http.client.RemoteDisconnected("Remote end closed connection without response"),
        ConnectionResetError(104, "Connection reset by peer"),
        TimeoutError("The read operation timed out"),
        http.client.IncompleteRead(b"half", 4),
    ],
    ids=repr,
)
def test_fetch_retries_what_can_pass_by_itself(network: FakeNetwork, error: Exception) -> None:
    network.answers = [error, b"body"]
    assert build_wheels.fetch(FILE_URL) == b"body"
    assert len(network.waits) == 1


@pytest.mark.parametrize(
    "error",
    [
        *(_http_error(status) for status in (400, 401, 403, 404, 410, 501)),
        urllib.error.URLError(ssl.SSLCertVerificationError(1, "certificate verify failed")),
        urllib.error.URLError("unknown url type: nope"),
    ],
    ids=repr,
)
def test_fetch_tries_once_when_a_retry_cannot_help(
    network: FakeNetwork, error: Exception, capsys: pytest.CaptureFixture[str]
) -> None:
    network.answers = [error, b"body"]
    with pytest.raises(type(error)) as raised:
        build_wheels.fetch(FILE_URL)
    assert raised.value is error
    assert network.requested == [FILE_URL]
    assert network.waits == [] and capsys.readouterr().err == ""


def test_fetch_raises_the_original_error_after_the_last_try(
    network: FakeNetwork, capsys: pytest.CaptureFixture[str]
) -> None:
    errors = [_http_error(503) for _ in range(4)]
    network.answers = [*errors, b"never asked for"]
    with pytest.raises(urllib.error.HTTPError) as raised:
        build_wheels.fetch(FILE_URL)
    assert raised.value is errors[-1]
    assert len(network.requested) == 4
    assert len(network.waits) == 3 and network.waits == sorted(set(network.waits))
    assert len(capsys.readouterr().err.splitlines()) == 3


def test_a_retried_keyring_is_still_checked(network: FakeNetwork, tmp_path: Path) -> None:
    network.answers = [_http_error(503), b"not the keyring", b"never asked for"]
    with pytest.raises(SystemExit, match="not the pinned"):
        build_wheels.pinned_keyring(tmp_path)
    # A wrong file isn't a server problem, so it isn't downloaded again.
    assert network.requested == [build_wheels.KEYRING_URL] * 2
    assert list(tmp_path.iterdir()) == []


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
def test_the_startup_error_has_stderr_read_after_the_process_exits(monkeypatch: pytest.MonkeyPatch) -> None:
    """Holds the stderr reader back until the exit status is in, the order that
    lost Node's output on macOS CI."""
    monkeypatch.setattr(driver_module, "node_floor", lambda: "The floor.")
    finish, drain = driver_module.Driver._finish, driver_module.Driver._drain_stderr  # noqa: SLF001
    exited = asyncio.Event()

    async def finish_after_exit(driver: driver_module.Driver, problem: str | None) -> None:
        process = driver._process  # noqa: SLF001
        assert process is not None
        wait = process.wait

        async def wait_then_release() -> int:
            code = await wait()
            asyncio.get_running_loop().call_soon(exited.set)  # runs once the caller yields
            return code

        monkeypatch.setattr(process, "wait", wait_then_release)
        await finish(driver, problem)

    async def late_drain(driver: driver_module.Driver) -> None:
        await exited.wait()
        await drain(driver)

    monkeypatch.setattr(driver_module.Driver, "_finish", finish_after_exit)
    monkeypatch.setattr(driver_module.Driver, "_drain_stderr", late_drain)
    with pytest.raises(mcpjam.NodeStartError) as raised:
        driver_module.Driver.start_sync()
    assert "GLIBC_2.28" in str(raised.value)


@pytest.mark.skipif(sys.platform == "win32", reason="the fake Node is a shell script")
@pytest.mark.usefixtures("broken_bundled_node")
def test_a_stderr_pipe_that_never_closes_does_not_hold_the_startup_error(monkeypatch: pytest.MonkeyPatch) -> None:
    """A process that inherited the driver's stderr can keep it open."""
    monkeypatch.setattr(driver_module, "node_floor", lambda: None)

    async def endless_drain(driver: driver_module.Driver) -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(driver_module.Driver, "_drain_stderr", endless_drain)
    with pytest.raises(mcpjam.DriverExitedError, match="exited with code 1"):
        driver_module.Driver.start_sync()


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
