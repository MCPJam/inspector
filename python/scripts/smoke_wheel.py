"""Smoke-tests an installed platform wheel with its bundled Node.

Run it with the Python of a fresh environment that has only the wheel and
``mcp`` installed, and no ``MCPJAM_*`` overrides. A system Node on ``PATH``
doesn't matter: mcpjam never reads ``PATH``, and this checks the Node it
runs is the bundled one:

    python scripts/smoke_wheel.py --engine-version 11.0.0

It checks that the bundled Node and driver are the ones used, that the
wheel carries ``THIRD_PARTY_NOTICES``, that ``mcpjam.__engine_version__``
matches, and runs one case: an official-SDK server served in process,
reached through the driver.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
from pathlib import Path


def notices_credit_node(bundle: Path, node_version: str) -> bool:
    """Whether the bundle's ``THIRD_PARTY_NOTICES``, read as UTF-8, credits its Node."""
    return f"Node.js {node_version}" in (bundle / "THIRD_PARTY_NOTICES").read_text(encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine-version", required=True, help="sdk/package.json's version")
    args = parser.parse_args()
    leaked = [name for name in ("MCPJAM_NODE_PATH", "MCPJAM_DRIVER_PATH") if os.environ.get(name)]
    if leaked:
        raise SystemExit(f"Unset {', '.join(leaked)}: the smoke test checks the bundled Node and driver.")

    from mcp.server.mcpserver import MCPServer

    import mcpjam
    from mcpjam import sync_api
    from mcpjam._runtime.locate import driver_path, node_path

    node, driver = node_path(), driver_path()
    assert "_driver" in node.parts, node
    assert driver.parent.name == "_driver", driver
    bundled = (driver.parent / "NODE_VERSION").read_text(encoding="utf-8").strip()
    reported = subprocess.run([str(node), "--version"], capture_output=True, text=True, check=True).stdout.strip()
    assert reported == f"v{bundled}", (reported, bundled)
    assert notices_credit_node(driver.parent, bundled), "THIRD_PARTY_NOTICES doesn't credit the bundled Node"
    assert mcpjam.__engine_version__ == args.engine_version, mcpjam.__engine_version__
    assert re.fullmatch(r"\d+\.\d+\.\d+((a|b|rc)\d+)?", mcpjam.__version__), mcpjam.__version__

    server = MCPServer("smoke")

    @server.tool()
    def shout(text: str) -> str:
        return text.upper()

    with mcpjam.serve_in_process_sync(server) as served:
        manager = sync_api.MCPClientManager()
        manager.connect_to_server("smoke", served.config)
        result = manager.execute_tool("smoke", "shout", {"text": "wheel"})
        assert result["content"][0]["text"] == "WHEEL", result
        manager.disconnect_all_servers()
    mcpjam.close()
    print(f"mcpjam {mcpjam.__version__} (engine {mcpjam.__engine_version__}) ran with its bundled Node.")


if __name__ == "__main__":
    main()
