"""The examples compile (pyright type-checks them too), and the one that needs
no model key runs as written."""

from __future__ import annotations

import compileall
import runpy
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


def test_every_example_compiles() -> None:
    assert compileall.compile_dir(str(EXAMPLES), quiet=1)


def test_the_in_process_example_runs() -> None:
    namespace = runpy.run_path(str(EXAMPLES / "in_process_tools.py"))
    assert namespace["main"]() == "sunny in Lima"
