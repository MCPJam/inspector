"""Run an MCPJam suite file from Python, as `mcpjam test` does, and write JUnit XML.

    MCPJAM_API_KEY=... OPENAI_API_KEY=... python examples/run_suite_file.py suite.yaml https://your-server.example/mcp

The suite file's `target.servers` names the server; this binds that name to a URL.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import mcpjam
from mcpjam import sync_api


def main(path: str, url: str, server_name: str = "server") -> int:
    try:
        result = sync_api.run_suite_file(
            Path(path).read_text(),
            {
                "servers": {server_name: {"config": {"url": url}}},
                "inference": {"mode": "byok", "provider_keys": {"openai": os.environ["OPENAI_API_KEY"]}},
            },
        )
    except mcpjam.SuiteFileRunError as error:
        print(f"{error.engine_code} ({error.phase}): {error}", file=sys.stderr)
        return 2
    Path("mcpjam-junit.xml").write_text(sync_api.render_structured_run_junit_xml(result["report"]))
    print(sync_api.format_local_eval_run_summary(result["report"]))
    return 0 if result["verdict"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
