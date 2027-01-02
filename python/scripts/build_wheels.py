"""Builds mcpjam's platform wheels, each carrying Node and the driver.

For each platform: downloads Node at ``python/.node-version`` from
nodejs.org, checks it against the release's signed ``SHASUMS256.txt``,
stages Node, ``sdk/driver-dist/driver.mjs`` and the version files in
``src/mcpjam/_driver``, and runs ``uv build --wheel`` with
``MCPJAM_WHEEL_PLATFORM`` set, so ``hatch_build.py`` tags it. A wheel over
60 MB stops the build.

Before anything is built, every npm package bundled into ``driver.mjs`` is
license-checked (``third_party.py``); one outside the allowlist stops the
build. Each wheel carries ``THIRD_PARTY_NOTICES``, and a CycloneDX SBOM of the
wheels is written to ``--sbom`` (outside ``--out``, which goes to PyPI as is).

    uv run python scripts/build_wheels.py [--platform win_amd64 ...]

The checksum list's signature is always checked, against the Node release
team's keyring at a pinned nodejs/release-keys commit whose sha256 is checked
too (``RELEASE_KEYS_COMMIT``, ``KEYRING_SHA256``). Moving the pin is a
reviewed change: do it when ``.node-version`` moves to a release signed by a
key the pinned keyring lacks. ``--keyring`` uses a local keyring instead;
``--skip-signature`` skips the check, for a local build only.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import io
import json
import os
import shutil
import ssl
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from third_party import Package, bundled_packages, license_problems, notices, python_dependencies, sbom

PYTHON = Path(__file__).resolve().parents[1]
REPO = PYTHON.parent
BUNDLE = PYTHON / "src" / "mcpjam" / "_driver"
DRIVER = REPO / "sdk" / "driver-dist" / "driver.mjs"
#: esbuild's record of what went into driver.mjs (tsup's `metafile` option).
DRIVER_META = REPO / "sdk" / "driver-dist" / "metafile-esm.json"
MAX_WHEEL_BYTES = 60 * 1024 * 1024

#: The nodejs/release-keys commit whose ``gpg-only-active-keys/pubring.kbx``
#: signs the Node we bundle, and that file's sha256.
RELEASE_KEYS_COMMIT = "481637f813e912c4aa3622d7964ab426c97b8e8d"
KEYRING_SHA256 = "140f2ad5260fd62773b6243ce8e1d3009645d558f121b8262c55e383dc285932"
KEYRING_URL = (
    f"https://raw.githubusercontent.com/nodejs/release-keys/{RELEASE_KEYS_COMMIT}/gpg-only-active-keys/pubring.kbx"
)

#: Wheel platform tag -> Node's name for the platform. Node 24 needs glibc
#: 2.28, which the manylinux tag enforces, and macOS 13.5, which a tag can't
#: say: pip only matches ``_0`` minor versions on macOS 11 and later, so these
#: wheels also install on macOS 13.0-13.4, where the bundled Node won't start.
#: The runtime names the floor when that happens (``locate.node_floor``).
PLATFORMS = {
    "manylinux_2_28_x86_64": "linux-x64",
    "manylinux_2_28_aarch64": "linux-arm64",
    "macosx_13_0_x86_64": "darwin-x64",
    "macosx_13_0_arm64": "darwin-arm64",
    "win_amd64": "win-x64",
    "win_arm64": "win-arm64",
}

#: Seconds to wait before each new try of a download: four tries in all.
RETRY_WAITS = (2, 5, 10)
#: The HTTP answers a new try can change.
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})


def download(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 - fixed https host
        return response.read()


def may_pass(error: Exception) -> bool:
    """Whether a new try could work: a busy server, a lost connection or a timeout."""
    if isinstance(error, urllib.error.HTTPError):
        return error.code in RETRY_STATUSES
    cause = error.reason if isinstance(error, urllib.error.URLError) else error
    if isinstance(cause, ssl.SSLCertVerificationError):
        return False
    return isinstance(cause, (OSError, http.client.IncompleteRead))


def fetch(url: str) -> bytes:
    """The file at ``url``, tried again after each of ``RETRY_WAITS`` when the
    failure may pass. It isn't checked here: that is the caller's job."""
    for wait in RETRY_WAITS:
        try:
            return download(url)
        # A connection lost mid-body is an IncompleteRead, which isn't an OSError.
        except (OSError, http.client.IncompleteRead) as error:
            if not may_pass(error):
                raise
            print(f"{url}: {type(error).__name__}: {error}; trying again in {wait}s", file=sys.stderr)
        time.sleep(wait)
    return download(url)


def pinned_keyring(workdir: Path) -> Path:
    """The release team's keyring at ``RELEASE_KEYS_COMMIT``, sha256-checked."""
    data = fetch(KEYRING_URL)
    digest = hashlib.sha256(data).hexdigest()
    if digest != KEYRING_SHA256:
        raise SystemExit(f"The keyring at {KEYRING_URL} has sha256 {digest}, not the pinned {KEYRING_SHA256}.")
    path = workdir / "node-release-keys.kbx"
    path.write_bytes(data)
    return path


def verified_text(signed: Path, keyring: Path) -> str:
    """The text gpgv vouches for in a clearsigned file. Anything outside the
    signed block, such as a line appended after the signature, isn't in it."""
    result = subprocess.run(
        ["gpgv", "--keyring", str(keyring.resolve()), "--output", "-", str(signed)],
        capture_output=True,
        check=False,
    )
    report = result.stderr.decode(errors="replace")
    if result.returncode != 0:
        raise SystemExit(f"gpgv refused {signed.name}:\n{report}")
    # Names the key that signed the release, for the build log.
    sys.stderr.write(report)
    return result.stdout.decode()


def parse_sums(text: str) -> dict[str, str]:
    """``<sha256>  <name>`` lines by name. A name listed twice is refused."""
    sums: dict[str, str] = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) != 2 or len(parts[0]) != 64:
            continue
        digest, name = parts
        if name in sums:
            raise SystemExit(f"The checksum list names {name} twice.")
        sums[name] = digest
    return sums


def checksums(version: str, keyring: Path | None, workdir: Path) -> dict[str, str]:
    """The release's checksums by file name, from its clearsigned list. With
    no ``keyring`` (``--skip-signature``) the list is read unverified."""
    signed = workdir / "SHASUMS256.txt.asc"
    signed.write_bytes(fetch(f"https://nodejs.org/dist/v{version}/SHASUMS256.txt.asc"))
    if keyring is None:
        print("warning: --skip-signature, so the checksum list's signature isn't checked", file=sys.stderr)
        return parse_sums(signed.read_text(encoding="utf-8"))
    return parse_sums(verified_text(signed, keyring))


def node_binary(version: str, node_platform: str, sums: dict[str, str]) -> tuple[bytes, bytes]:
    """Node's executable and its LICENSE, from the checked archive."""
    windows = node_platform.startswith("win")
    name = f"node-v{version}-{node_platform}.{'zip' if windows else 'tar.xz'}"
    archive = fetch(f"https://nodejs.org/dist/v{version}/{name}")
    digest = hashlib.sha256(archive).hexdigest()
    if sums.get(name) != digest:
        raise SystemExit(f"{name}: sha256 {digest} doesn't match the release's {sums.get(name)}.")
    root = f"node-v{version}-{node_platform}"
    if windows:
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            return zipped.read(f"{root}/node.exe"), zipped.read(f"{root}/LICENSE")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:xz") as tarred:
        binary, license_file = tarred.extractfile(f"{root}/bin/node"), tarred.extractfile(f"{root}/LICENSE")
        assert binary is not None and license_file is not None
        return binary.read(), license_file.read()


def write_notices(bundle: Path, packages: list[Package], version: str, node_license: str) -> None:
    """Writes ``THIRD_PARTY_NOTICES`` as UTF-8: license texts aren't all ASCII."""
    (bundle / "THIRD_PARTY_NOTICES").write_text(notices(packages, version, node_license), encoding="utf-8")


def stage(platform: str, version: str, sums: dict[str, str], packages: list[Package]) -> None:
    shutil.rmtree(BUNDLE, ignore_errors=True)
    node_dir = BUNDLE / "node"
    (node_dir / "bin").mkdir(parents=True)
    binary, license_text = node_binary(version, PLATFORMS[platform], sums)
    target = node_dir / ("node.exe" if platform.startswith("win") else "bin/node")
    target.write_bytes(binary)
    target.chmod(0o755)
    (node_dir / "LICENSE").write_bytes(license_text)
    write_notices(BUNDLE, packages, version, license_text.decode())
    shutil.copy2(DRIVER, BUNDLE / "driver.mjs")
    (BUNDLE / "NODE_VERSION").write_text(version + "\n", encoding="utf-8")
    engine = json.loads((REPO / "sdk" / "package.json").read_text(encoding="utf-8"))["version"]
    (BUNDLE / "ENGINE_VERSION").write_text(engine + "\n", encoding="utf-8")


def build(platform: str, out: Path) -> Path:
    before = set(out.glob("*.whl"))
    env = {**os.environ, "MCPJAM_WHEEL_PLATFORM": platform}
    subprocess.run(["uv", "build", "--wheel", "--out-dir", str(out), str(PYTHON)], check=True, env=env)
    [wheel] = set(out.glob("*.whl")) - before
    size = wheel.stat().st_size
    print(f"{wheel.name}: {size / 1024 / 1024:.1f} MB")
    if size > MAX_WHEEL_BYTES:
        raise SystemExit(f"{wheel.name} is over the 60 MB ceiling; this goes to the engineer before anything ships.")
    return wheel


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--platform", action="append", choices=sorted(PLATFORMS), help="default: all")
    signature = parser.add_mutually_exclusive_group()
    signature.add_argument("--keyring", type=Path, help="a local copy of the Node release team's keyring")
    signature.add_argument(
        "--skip-signature", action="store_true", help="don't check the checksum list's signature (local builds only)"
    )
    parser.add_argument("--out", type=Path, default=PYTHON / "dist")
    parser.add_argument("--sbom", type=Path, default=PYTHON / "sbom" / "mcpjam.cdx.json", help="where the SBOM goes")
    args = parser.parse_args()
    for needed in (DRIVER, DRIVER_META):
        if not needed.is_file():
            raise SystemExit(f"Build the driver first: npm run build:driver -w @mcpjam/sdk (missing {needed}).")
    packages = bundled_packages(DRIVER_META, REPO / "sdk")
    problems = license_problems(packages)
    if problems:
        raise SystemExit(
            "These packages bundled into driver.mjs have a license outside third_party.ALLOWED_LICENSES:\n  "
            + "\n  ".join(problems)
        )
    version = (PYTHON / ".node-version").read_text(encoding="utf-8").strip().lstrip("v")
    args.out.mkdir(parents=True, exist_ok=True)
    work = args.out / ".node-download"
    work.mkdir(exist_ok=True)
    keyring: Path | None = None if args.skip_signature else args.keyring or pinned_keyring(work)
    sums = checksums(version, keyring, work)
    wheels: list[Path] = []
    try:
        for platform in args.platform or PLATFORMS:
            stage(platform, version, sums, packages)
            wheels.append(build(platform, args.out))
    finally:
        shutil.rmtree(BUNDLE, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)
    # The wheel's name carries the PEP 440 version hatch_build.py derived.
    package_version = wheels[0].name.split("-")[1]
    args.sbom.parent.mkdir(parents=True, exist_ok=True)
    document = sbom(package_version, version, packages, python_dependencies(PYTHON / "uv.lock"))
    args.sbom.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    print(f"SBOM: {args.sbom} ({len(document['components'])} components)")


if __name__ == "__main__":
    main()
