"""The generated sync API's guards, and the generator's own."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

import mcpjam
from mcpjam import sync_api

GENERATOR = Path(__file__).resolve().parents[1] / "scripts" / "generate_sync.py"


def _generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_sync", GENERATOR)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _execute(_executor: Any, _context: Any) -> None:
    return None


def test_an_async_object_passed_to_the_sync_api_is_refused_by_name() -> None:
    suite = sync_api.EvalSuite({"name": "guard"})
    with pytest.raises(TypeError, match="Expected an mcpjam.sync_api object, got EvalTest"):
        suite.add(mcpjam.EvalTest({"id": "t", "name": "t", "execute": _execute}))


@pytest.mark.parametrize("annotation", ["ToolList | None", "list[PromptResult]", "Remote"])
def test_the_generator_refuses_a_result_it_cannot_wrap(annotation: str) -> None:
    generator = _generator()
    emitter = generator.Emitter(generator.api_classes())
    with pytest.raises(SystemExit, match="only a bare API class"):
        emitter.result("call()", annotation, _execute)
    assert emitter.result("call()", "ToolList", _execute) == "ToolList._wrap(call(), self._driver)"
