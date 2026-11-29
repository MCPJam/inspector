"""Builds mcpjam's platform wheels, each carrying Node and the driver.

For each platform: downloads Node at ``python/.node-version`` from
nodejs.org, checks it against the release's signed ``SHASUMS256.txt``,
stages Node, ``sdk/driver-dist/driver.mjs`` and the version files in
``src/mcpjam/_driver``, and runs ``uv build --wheel`` with
``MCPJAM_WHEEL_PLATFORM`` set, so ``hatch_build.py`` tags it. A wheel over
60 MB stops the build.

    uv run python scripts/build_wheels.py --keyring pubring.kbx [--platform win_amd64 ...]

``--keyring`` is the Node release team's keyring (nodejs/release-keys,
``gpg-only-active-keys/pubring.kbx``); without it the signature isn't
checked, only the sha256, and the script says so. CI always passes it.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

PYTHON = Path(__file__).resolve().parents[1]
REPO = PYTHON.parent
BUNDLE = PYTHON / "src" / "mcpjam" / "_driver"
DRIVER = REPO / "sdk" / "driver-dist" / "driver.mjs"
MAX_WHEEL_BYTES = 60 * 1024 * 1024

#: Wheel platform tag -> Node's name for the platform. Node 24 needs glibc
#: 2.28 and macOS 13.5, which the tags say.
PLATFORMS = {
    "manylinux_2_28_x86_64": "linux-x64",
    "manylinux_2_28_aarch64": "linux-arm64",
    "macosx_13_0_x86_64": "darwin-x64",
    "macosx_13_0_arm64": "darwin-arm64",
    "win_amd64": "win-x64",
    "win_arm64": "win-arm64",
}


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 - fixed https host
        return response.read()


def checksums(version: str, keyring: Path | None, workdir: Path) -> dict[str, str]:
    """The release's checksums by file name, from its clearsigned list."""
    signed = workdir / "SHASUMS256.txt.asc"
    signed.write_bytes(fetch(f"https://nodejs.org/dist/v{version}/SHASUMS256.txt.asc"))
    if keyring is None:
        print("warning: no --keyring, so the checksum list's signature isn't checked", file=sys.stderr)
    else:
        subprocess.run(["gpgv", "--keyring", str(keyring.resolve()), str(signed)], check=True)
    sums: dict[str, str] = {}
    for line in signed.read_text().splitlines():
        parts = line.split()
        if len(parts) == 2 and len(parts[0]) == 64:
            sums[parts[1]] = parts[0]
    return sums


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


def stage(platform: str, version: str, sums: dict[str, str]) -> None:
    shutil.rmtree(BUNDLE, ignore_errors=True)
    node_dir = BUNDLE / "node"
    (node_dir / "bin").mkdir(parents=True)
    binary, license_text = node_binary(version, PLATFORMS[platform], sums)
    target = node_dir / ("node.exe" if platform.startswith("win") else "bin/node")
    target.write_bytes(binary)
    target.chmod(0o755)
    (node_dir / "LICENSE").write_bytes(license_text)
    shutil.copy2(DRIVER, BUNDLE / "driver.mjs")
    (BUNDLE / "NODE_VERSION").write_text(version + "\n")
    engine = json.loads((REPO / "sdk" / "package.json").read_text())["version"]
    (BUNDLE / "ENGINE_VERSION").write_text(engine + "\n")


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
    parser.add_argument("--keyring", type=Path, help="the Node release team's GnuPG keyring")
    parser.add_argument("--out", type=Path, default=PYTHON / "dist")
    args = parser.parse_args()
    if not DRIVER.is_file():
        raise SystemExit(f"Build the driver first: npm run build:driver -w @mcpjam/sdk (missing {DRIVER}).")
    version = (PYTHON / ".node-version").read_text().strip().lstrip("v")
    args.out.mkdir(parents=True, exist_ok=True)
    work = args.out / ".node-download"
    work.mkdir(exist_ok=True)
    sums = checksums(version, args.keyring, work)
    try:
        for platform in args.platform or PLATFORMS:
            stage(platform, version, sums)
            build(platform, args.out)
    finally:
        shutil.rmtree(BUNDLE, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
