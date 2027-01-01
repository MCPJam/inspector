"""Compile the examples and run smoke checks through the public examples."""

from __future__ import annotations

import compileall
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


def test_every_example_compiles() -> None:
    assert compileall.compile_dir(str(EXAMPLES), quiet=1)


def test_the_in_process_example_runs() -> None:
    namespace = runpy.run_path(str(EXAMPLES / "in_process_tools.py"))
    assert namespace["main"]() == "sunny in Lima"


@pytest.mark.parametrize(
    ("fixtures", "calls_tool"),
    [
        pytest.param([{"text": "I can answer without one."}], False, id="text-only"),
        pytest.param([{"toolCalls": [{"name": "echo", "arguments": {"text": "hello"}}]}], True, id="tool-call"),
    ],
    indirect=["fixtures"],
)
def test_pytest_example_requires_a_tool_call(
    monkeypatch: pytest.MonkeyPatch, fixtures: dict[str, str], calls_tool: bool
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", fixtures["llm"])
    monkeypatch.setenv("MCP_SERVER_URL", fixtures["mrtr"])
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", str(EXAMPLES / "test_evals_with_pytest.py")],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    output = result.stdout + result.stderr
    if calls_tool:
        assert result.returncode == pytest.ExitCode.OK, output
        assert "2 passed" in output
    else:
        assert result.returncode == pytest.ExitCode.TESTS_FAILED, output
        assert "2 failed" in output
        assert "Expected the model to call at least one tool." in output
