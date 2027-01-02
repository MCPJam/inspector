r"""Run an MCPJam suite file from Python, as `mcpjam test` does, and write JUnit XML.

    MCPJAM_API_KEY=... OPENAI_API_KEY=... python examples/run_suite_file.py \
        suite.yaml https://your-server.example/mcp --server-name weather

Use the name from the suite file's `target.servers`. Omit the option if the name is `server`.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import mcpjam
from mcpjam import sync_api


def main(path: str, url: str, server_name: str = "server") -> int:
    try:
        result = sync_api.run_suite_file(
            Path(path).read_text(encoding="utf-8"),
            {
                "servers": {server_name: {"config": {"url": url}}},
                "inference": {"mode": "byok", "provider_keys": {"openai": os.environ["OPENAI_API_KEY"]}},
            },
        )
    except mcpjam.SuiteFileRunError as error:
        print(f"{error.engine_code} ({error.phase}): {error}", file=sys.stderr)
        return 2
    Path("mcpjam-junit.xml").write_text(sync_api.render_structured_run_junit_xml(result["report"]), encoding="utf-8")
    print(sync_api.format_local_eval_run_summary(result["report"]))
    return 0 if result["verdict"] == "passed" else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run a suite file and write JUnit XML.")
    parser.add_argument("suite", help="Path to the suite file")
    parser.add_argument("url", help="MCP server URL")
    parser.add_argument("--server-name", default="server", help="Name in target.servers (default: %(default)s)")
    args = parser.parse_args()
    sys.exit(main(args.suite, args.url, args.server_name))
