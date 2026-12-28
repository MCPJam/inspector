"""Eval cases as pytest items, plus a gate item for the whole run.

    OPENAI_API_KEY=... MCP_SERVER_URL=https://your-server.example/mcp pytest examples/test_evals_with_pytest.py

Each case becomes an item named after it; the suite runs once and every
item reads that run. Set MCPJAM_API_KEY to save the run to MCPJam.
"""

from __future__ import annotations

import os
from collections.abc import Iterator

import pytest

import mcpjam
from mcpjam import sync_api
from mcpjam.pytest import eval_suite

if not os.environ.get("OPENAI_API_KEY") or not os.environ.get("MCP_SERVER_URL"):
    pytest.skip("Set OPENAI_API_KEY and MCP_SERVER_URL to run these evals.", allow_module_level=True)


@pytest.fixture
def runner() -> Iterator[sync_api.HostRunner]:
    manager = sync_api.MCPClientManager()
    manager.connect_to_server("server", {"url": os.environ["MCP_SERVER_URL"]})
    yield sync_api.HostRunner(
        {
            "model": "openai/gpt-5-mini",
            "api_key": os.environ["OPENAI_API_KEY"],
            "tools": manager.get_tools(),
            "mcp_client_manager": manager,
        }
    )
    manager.disconnect_all_servers()


def use_a_tool(executor: sync_api.HostExecutor, _context: object) -> None:
    result = executor.run("Use one of your tools and tell me the result.")
    if not result.get_tool_calls():
        raise AssertionError("Expected the model to call at least one tool.")


suite = sync_api.EvalSuite({"name": "server smoke"})
# Mint each id once with mcpjam.mint_case_id() and commit it: it's the case's identity.
suite.add(
    sync_api.EvalTest(
        {
            "id": "c_q3Zr8LwVb2xNc5TjKp0Ha",
            "name": "uses a tool when asked to",
            "execute": use_a_tool,
            "evaluators": {"mode": "extend", "list": [mcpjam.assertion({"type": "noToolErrors"})]},
        }
    )
)

test_server_smoke = eval_suite(suite, executor="runner", run={"iterations": 3}, gate={"minimum_pass_rate": 0.66})
