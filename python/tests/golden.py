"""Reads the golden fixtures shared with the TypeScript suite.

Each fixture in ``sdk/tests/golden/`` holds recorded inputs and the engine's
output for each; the TS suite keeps them current (see ``golden.ts`` there).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

GOLDEN_DIR = Path(__file__).resolve().parents[2] / "sdk" / "tests" / "golden"


def golden_cases(name: str) -> list[Any]:
    """The cases of ``<name>.json``, for ``pytest.mark.parametrize``."""
    fixture = json.loads((GOLDEN_DIR / f"{name}.json").read_text(encoding="utf-8"))
    return [pytest.param(case["input"], case["output"], id=case["name"]) for case in fixture["cases"]]


def golden_probes(name: str) -> list[str]:
    """The arguments every case of ``<name>.json`` is probed with."""
    fixture = json.loads((GOLDEN_DIR / f"{name}.json").read_text(encoding="utf-8"))
    return list(fixture.get("probes", []))
