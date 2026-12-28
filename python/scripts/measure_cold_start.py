"""Measures the driver's cold start: spawn to handshake.

Records the first spawn and the median of 10 warm spawns, prints them, adds
them to the GitHub job summary, and exits 1 when the median is over the
tracer threshold (2 s).

    uv run python scripts/measure_cold_start.py
"""

from __future__ import annotations

import json
import os
import platform
import statistics
import subprocess
import sys
import threading
import time

from mcpjam._runtime.driver import PROTOCOL_VERSION
from mcpjam._runtime.locate import driver_path, node_path

THRESHOLD_SECONDS = 2.0
WARM_RUNS = 10
HANDSHAKE_TIMEOUT = 30


def spawn_to_handshake() -> float:
    start = time.perf_counter()
    process = subprocess.Popen(
        [str(node_path()), str(driver_path())],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    assert process.stdin is not None and process.stdout is not None
    hello = {"protocolVersion": PROTOCOL_VERSION, "client": {"name": "measure", "version": "0"}}
    process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "driver.hello", "params": hello}) + "\n")
    process.stdin.flush()
    stdout = process.stdout
    lines: list[str] = []
    # readline can't time out, so it runs on a thread the deadline doesn't wait for.
    reader = threading.Thread(target=lambda: lines.append(stdout.readline()), daemon=True)
    reader.start()
    reader.join(HANDSHAKE_TIMEOUT)
    if not lines:
        process.kill()
        process.wait()
        raise SystemExit(f"The driver didn't answer the handshake within {HANDSHAKE_TIMEOUT} s.")
    reply = json.loads(lines[0])
    elapsed = time.perf_counter() - start
    process.stdin.close()
    process.wait(timeout=30)
    if "result" not in reply:
        raise SystemExit(f"The driver refused the handshake: {reply}")
    return elapsed


def main() -> int:
    first = spawn_to_handshake()
    warm = [spawn_to_handshake() for _ in range(WARM_RUNS)]
    median = statistics.median(warm)
    runner = f"{platform.system()} {platform.machine()}"
    line = f"Driver cold start on {runner}: first {first:.3f} s, median of {WARM_RUNS} warm {median:.3f} s"
    print(line)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as out:
            out.write(f"- {line} (threshold {THRESHOLD_SECONDS} s)\n")
    if median > THRESHOLD_SECONDS:
        print(f"Over the {THRESHOLD_SECONDS} s threshold.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
