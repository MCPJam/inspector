"""Run MCPJam evals as pytest tests: one item per case, plus a gate item.

Mirrors ``@mcpjam/vitest``. A suite runs once, in a fixture its items share,
because it is one hosted run with one aggregate config hash; each case item
then asserts over that run. The gate item answers a different question,
whether the run meets the policy, so a run where every case passed can still
fail it.

``eval_suite`` returns a test function; assign it to a ``test_*`` name::

    test_refund_flows = eval_suite(suite, executor="refund_runner", run={"iterations": 25},
                                   gate={"minimum_pass_rate": 0.9})

``executor`` names a fixture that returns a ``HostRunner``. A sync suite
(``mcpjam.sync_api``) runs on the test thread; an async suite runs on the
event loop of the item that first needs it, which pytest-asyncio supplies,
so objects from async fixtures work in async callbacks.
"""

from __future__ import annotations

import hashlib
import importlib.util
import inspect
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

import pytest

from ._api import EvalSuite, EvalTest

#: The item id of the policy gate.
GATE_ITEM_ID = "eval gate"


@dataclass(frozen=True)
class Case:
    """One case item: the test's name, and its declared id."""

    name: str
    id: str


@dataclass(frozen=True, eq=False)
class Spec:
    """One declared suite or test. Compared by identity: it keys the run cache."""

    target: Any
    executor: str
    run: Mapping[str, Any]
    gate: Mapping[str, Any] | None
    cases: tuple[Case, ...]
    is_async: bool
    #: True for ``eval_test``: one case, gated with the run-result input.
    single: bool = False


@dataclass(frozen=True)
class Item:
    """What one pytest item checks: a case, or the gate when ``case`` is None."""

    spec: Spec
    case: Case | None = field(default=None)


def _is_async(target: Any) -> bool:
    if isinstance(target, (EvalSuite, EvalTest)):
        if importlib.util.find_spec("pytest_asyncio") is None:
            raise pytest.UsageError(
                "An async EvalSuite or EvalTest needs pytest-asyncio. Install it, or build the suite with "
                "mcpjam.sync_api."
            )
        return True
    return False


def _item_id(case: Case) -> str:
    return f"{case.name} [{case.id}]" if case.id else case.name


def _group(cases: tuple[Case, ...]) -> str:
    """The suite's ``xdist_group``. Derived from its cases, so every worker
    names it the same and collects the same node ids."""
    digest = hashlib.sha256("\n".join(f"{case.id}\t{case.name}" for case in cases).encode()).hexdigest()
    return f"mcpjam-{digest[:12]}"


def _test_function(spec: Spec) -> Callable[..., Any]:
    items = [Item(spec, case) for case in spec.cases]
    ids = ["passes" if spec.single else _item_id(case) for case in spec.cases]
    if spec.gate is not None:
        items.append(Item(spec))
        ids.append(GATE_ITEM_ID)
    run_fixture = "mcpjam_async_run" if spec.is_async else "mcpjam_run"

    def check(arguments: dict[str, Any]) -> None:
        from .pytest_plugin import check_item

        check_item(arguments["mcpjam_item"], arguments[run_fixture], arguments["request"])

    if spec.is_async:

        async def test_async(**arguments: Any) -> None:
            check(arguments)

        function: Callable[..., Any] = test_async
    else:

        def test_sync(**arguments: Any) -> None:
            check(arguments)

        function = test_sync

    # The executor comes before the run fixture, so pytest has resolved it by
    # the time the run fixture asks for it.
    names = ["mcpjam_item", spec.executor, run_fixture, "request"]
    parameter = inspect.Parameter.POSITIONAL_OR_KEYWORD
    function.__signature__ = inspect.Signature([inspect.Parameter(n, parameter) for n in names])
    marks = [
        pytest.mark.parametrize("mcpjam_item", items, ids=ids),
        pytest.mark.xdist_group(_group(spec.cases)),
        pytest.mark.mcpjam_eval,
    ]
    if spec.is_async:
        marks.append(pytest.mark.asyncio)
    for mark in marks:
        function = mark(function)
    return function


def eval_suite(
    suite: Any,
    *,
    executor: str,
    run: Mapping[str, Any] | None = None,
    gate: Mapping[str, Any] | None = None,
) -> Callable[..., Any]:
    """A test function with one item per case in ``suite``, plus a gate item
    when ``gate`` is given. Assign it to a ``test_*`` name in a test module."""
    cases = tuple(Case(test.name, test.id) for test in suite.get_all())
    spec = Spec(suite, executor, dict(run or {}), None if gate is None else dict(gate), cases, _is_async(suite))
    return _test_function(spec)


def eval_test(
    test: Any,
    *,
    executor: str,
    run: Mapping[str, Any] | None = None,
    gate: Mapping[str, Any] | None = None,
) -> Callable[..., Any]:
    """The single-case form: a ``passes`` item, plus a gate item when ``gate`` is given."""
    case = Case(test.name, test.id)
    spec = Spec(
        test, executor, dict(run or {}), None if gate is None else dict(gate), (case,), _is_async(test), single=True
    )
    return _test_function(spec)


__all__ = ["GATE_ITEM_ID", "eval_suite", "eval_test"]
