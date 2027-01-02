"""The Python generator (``scripts/generate.ts``) refuses ambiguous model names."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[2]
GENERATOR = REPO / "python" / "scripts" / "generate.ts"


def generate(methods: dict[str, Any]) -> subprocess.CompletedProcess[str]:
    node = os.environ.get("MCPJAM_NODE_PATH") or shutil.which("node")
    assert node, "the generator runs on Node"
    protocol = json.dumps({"protocolVersion": "1", "methods": methods})
    script = f"import {{ generate }} from {json.dumps(GENERATOR.as_uri())};\ngenerate({protocol});\n"
    return subprocess.run(
        [node, "--import", "tsx", "--input-type=module", "-e", script],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )


def method(properties: dict[str, Any], defs: dict[str, Any] | None = None) -> dict[str, Any]:
    params: dict[str, Any] = {"type": "object", "properties": properties}
    if defs:
        params["$defs"] = defs
    return {"params": params, "result": {}}


OPTIONS_A = {"type": "object", "properties": {"a": {"type": "string"}}}
OPTIONS_B = {"type": "object", "properties": {"b": {"type": "number"}}}


def test_two_methods_with_different_defs_of_one_name_are_refused() -> None:
    result = generate(
        {
            "A.run": method({"options": {"$ref": "#/$defs/Options"}}, {"Options": OPTIONS_A}),
            "B.run": method({"options": {"$ref": "#/$defs/Options"}}, {"Options": OPTIONS_B}),
        }
    )
    assert result.returncode != 0
    assert "different schemas named Options" in result.stderr


def test_an_inline_object_named_like_a_def_is_refused() -> None:
    # A.run's inline `options` object is named ARunOptions, which B.run also defines.
    result = generate(
        {
            "A.run": method({"options": OPTIONS_A}),
            "B.run": method({"options": {"$ref": "#/$defs/ARunOptions"}}, {"ARunOptions": OPTIONS_B}),
        }
    )
    assert result.returncode != 0
    assert "both named ARunOptions" in result.stderr


@pytest.mark.parametrize("reordered", [False, True])
def test_one_schema_shared_under_one_name_is_fine(reordered: bool) -> None:
    shared = {"properties": {"a": {"type": "string"}}, "type": "object"} if reordered else OPTIONS_A
    result = generate(
        {
            "A.run": method({"options": {"$ref": "#/$defs/Options"}}, {"Options": OPTIONS_A}),
            "B.run": method({"options": {"$ref": "#/$defs/Options"}}, {"Options": shared}),
        }
    )
    assert result.returncode == 0, result.stderr
