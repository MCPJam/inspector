"""Fixtures for driver-backed tests.

The driver bundle comes from ``npm run build:driver -w @mcpjam/sdk``; the MCP
server, scripted LLM and fake MCPJam backend come from the SDK's driver test
fixtures, started once per session.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

import mcpjam

REPO = Path(__file__).resolve().parents[2]
DRIVER = REPO / "sdk" / "driver-dist" / "driver.mjs"
SERVE = REPO / "sdk" / "tests" / "driver" / "fixtures" / "serve.ts"

SCRIPT = [
    {"match": "confirm", "toolCalls": [{"name": "confirm", "arguments": {"topic": "tea"}}], "text": "confirmed"},
    {"match": "forecast", "toolCalls": [{"name": "forecast", "arguments": {"city": "Lima"}}], "text": "forecasted"},
    {"match": "count", "toolCalls": [{"name": "guarded_count", "arguments": {}}], "text": "counted"},
    {"match": "echo", "toolCalls": [{"name": "echo", "arguments": {"text": "hello"}}], "text": "echoed"},
    {"text": "hello"},
]


def _node() -> str:
    node = os.environ.get("MCPJAM_NODE_PATH") or shutil.which("node")
    if not node:
        pytest.exit("Node isn't on PATH; set MCPJAM_NODE_PATH.", returncode=2)
    return node


@pytest.fixture(scope="session")
def fixtures(request: pytest.FixtureRequest) -> Iterator[dict[str, str]]:
    process = subprocess.Popen(
        [_node(), "--import", "tsx", str(SERVE)],
        cwd=REPO,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env={**os.environ, "SCRIPTED_LLM_SCRIPT": json.dumps(getattr(request, "param", SCRIPT))},
    )
    assert process.stdout is not None and process.stdin is not None
    urls: dict[str, str] = json.loads(process.stdout.readline())
    yield urls
    process.stdin.close()
    process.wait(timeout=10)


@pytest.fixture(scope="session", autouse=True)
def driver_env(fixtures: dict[str, str]) -> Iterator[None]:
    if not DRIVER.is_file():
        pytest.exit(f"Build the driver first: npm run build:driver -w @mcpjam/sdk (missing {DRIVER}).", returncode=2)
    os.environ.update(
        {
            "MCPJAM_NODE_PATH": _node(),
            "MCPJAM_DRIVER_PATH": str(DRIVER),
            "MCPJAM_BASE_URL": fixtures["mcpjam"],
            "MCPJAM_API_KEY": "sk_test_fixture",
            "DO_NOT_TRACK": "1",
            "MCPJAM_GIT_AUTODETECT": "false",
            # The SDK's own runner unless the caller picks an engine, whether
            # or not this checkout built the app's: these fixtures script
            # that runner's model calls.
            "MCPJAM_EVAL_ENGINE": os.environ.get("MCPJAM_EVAL_ENGINE", "sdk"),
        }
    )
    yield
    mcpjam.close()


def accept_all(request: dict[str, Any]) -> dict[str, Any]:
    """An MRTR collector that accepts every embedded request."""
    return {key: {"action": "accept", "content": {"answer": "yes"}} for key in request["inputRequests"]}


def runner_config(fixtures: dict[str, str], tools: Any, manager: Any) -> dict[str, Any]:
    return {
        "model": "scripted/scripted",
        "api_key": "test-key",
        "custom_providers": {
            "scripted": {
                "name": "scripted",
                "protocol": "openai-compatible",
                "base_url": fixtures["llm"],
                "model_ids": ["scripted"],
                "api_key": "test-key",
                "use_chat_completions": True,
            }
        },
        "tools": tools,
        "mcp_client_manager": manager,
    }
