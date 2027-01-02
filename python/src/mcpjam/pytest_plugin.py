"""The pytest plugin behind ``mcpjam.pytest``, enabled by the ``pytest11``
entry point (``-p no:mcpjam`` turns it off).

Each declared suite runs once per session, in ``mcpjam_run`` (a sync suite)
or ``mcpjam_async_run`` (an async one, registered when pytest-asyncio is
installed). Whatever that run raises is a setup error on every item of the
suite. The run's results, failure reports and gate report are kept as data,
so the items only read them.
"""

from __future__ import annotations

import importlib.util
from collections.abc import Generator
from dataclasses import dataclass, field
from typing import Any, cast

import pytest

from ._generated.protocol import GatePolicy
from ._runtime.driver import Driver
from ._runtime.remote import coerce, default_driver, default_driver_sync, encode
from .pytest import Item, Spec

#: pytest-xdist modes that would split a suite across workers or run it on each.
_SPLITTING_MODES = ("load", "worksteal", "each")
_KEEP_TOGETHER = "Use --dist loadfile or --dist loadscope, which keep a test function's items on one worker."


@dataclass
class Outcome:
    """A suite's one run, as its items read it."""

    #: Case results by test name (``EvalRunResult`` data).
    runs: dict[str, dict[str, Any]] = field(default_factory=dict[str, dict[str, Any]])
    #: The engine's failure report, for each case with a failed iteration.
    reports: dict[str, str] = field(default_factory=dict[str, str])
    #: ``{"report": GateReport, "text": str}`` when the spec has a gate.
    gate: dict[str, Any] | None = None
    error: BaseException | None = None


_RUNS = pytest.StashKey[dict[Spec, Outcome]]()


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "mcpjam_eval: an item that checks one MCPJam eval case or gate")
    config.addinivalue_line("markers", "mcpjam_blocked(reason): an eval item that can't run as configured")
    # pytest-xdist registers this when installed; without it, the mark would warn.
    config.addinivalue_line("markers", "xdist_group(name): keep these items on one pytest-xdist worker")
    if importlib.util.find_spec("pytest_asyncio") is not None:
        config.pluginmanager.register(_async_fixtures(), "mcpjam-async-run")


@pytest.hookimpl(optionalhook=True)
def pytest_configure_node(node: Any) -> None:
    """pytest-xdist, on the controller: hands each worker the --dist mode,
    which xdist resets to ``no`` on workers."""
    node.workerinput["mcpjam_dist"] = node.config.getvalue("dist")


def _dist(config: pytest.Config) -> str:
    workerinput: object = getattr(config, "workerinput", None)
    if isinstance(workerinput, dict):
        return str(cast(dict[str, Any], workerinput).get("mcpjam_dist", "no"))
    return str(getattr(config.option, "dist", "no"))


def _splitting(dist: str) -> str:
    return (
        f"MCPJam eval suites can't run under pytest-xdist's --dist {dist}: it would split a suite across "
        f"workers or run it on every worker, and each would make its own hosted run. {_KEEP_TOGETHER}"
    )


@pytest.hookimpl(wrapper=True)
def pytest_make_collect_report(
    collector: pytest.Collector,
) -> Generator[None, pytest.CollectReport, pytest.CollectReport]:
    """A module with eval items is a collection error under a pytest-xdist
    mode that would split or repeat its suites, so the run stops there."""
    report = yield
    dist = _dist(collector.config)
    evals = [node for node in report.result if isinstance(node, pytest.Item) and node.get_closest_marker("mcpjam_eval")]
    if dist in _SPLITTING_MODES and report.passed and evals:
        report.outcome = "failed"
        report.longrepr = _splitting(dist)
        report.result = []
    return report


def _has_group(nodeid: str) -> bool:
    # Match xdist's scheduler: an @ inside a parameter ID isn't a group.
    return nodeid.rfind("@") > nodeid.rfind("]")


def _ensure_xdist_group(item: pytest.Item) -> bool:
    nodeid = item.nodeid
    if _has_group(nodeid):
        return True
    # xdist 3.8 still writes _nodeid; pytest 9.2 reads the structured _id.
    legacy = getattr(item, "_nodeid", None)
    if isinstance(legacy, str) and legacy.startswith(f"{nodeid}@") and _has_group(legacy) and hasattr(item, "id"):
        object.__setattr__(item, "_id", item.id.parse(legacy))
    return _has_group(item.nodeid)


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """After xdist adds group suffixes, make sure every eval item can be scheduled by group."""
    if _dist(config) != "loadgroup":
        return
    evals = [item for item in items if item.get_closest_marker("mcpjam_eval")]
    grouped = [_ensure_xdist_group(item) for item in evals]
    if all(grouped):
        return
    message = (
        "pytest-xdist's --dist loadgroup didn't group the MCPJam eval items on this pytest version, so a "
        f"suite would split across workers. {_KEEP_TOGETHER}"
    )
    for item in evals:
        item.add_marker(pytest.mark.mcpjam_blocked(message))


def _spec(request: pytest.FixtureRequest) -> Spec:
    blocked = request.node.get_closest_marker("mcpjam_blocked")
    if blocked is not None:
        pytest.fail(str(blocked.args[0]), pytrace=False)
    item: Item = request.node.callspec.params["mcpjam_item"]
    return item.spec


def _cached(request: pytest.FixtureRequest, spec: Spec) -> Outcome | None:
    outcome = request.config.stash.setdefault(_RUNS, {}).get(spec)
    if outcome is not None and outcome.error is not None:
        raise RuntimeError(f"The eval run failed in an earlier item: {outcome.error!r}") from outcome.error
    return outcome


def _store(request: pytest.FixtureRequest, spec: Spec, outcome: Outcome) -> Outcome:
    request.config.stash.setdefault(_RUNS, {})[spec] = outcome
    return outcome


async def _gate(spec: Spec, driver: Driver) -> dict[str, Any] | None:
    if spec.gate is None:
        return None
    kind = "EvalTest" if spec.single else "EvalSuite"
    params = {
        "self": await encode(spec.target, driver),
        "policy": await encode(coerce(spec.gate, (GatePolicy,)), driver),
    }
    return dict(await driver.call(f"{kind}._gate", params))


def _runs(spec: Spec, result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    if spec.single:
        return {spec.cases[0].name: result}
    return dict(result.get("tests") or {})


def _tests(spec: Spec) -> dict[str, Any]:
    if spec.single:
        return {spec.cases[0].name: spec.target}
    return {test.name: test for test in spec.target.get_all()}


@pytest.fixture
def mcpjam_run(request: pytest.FixtureRequest) -> Outcome:
    """Runs a sync suite once per session and returns what its items read."""
    spec = _spec(request)
    cached = _cached(request, spec)
    if cached is not None:
        return cached
    executor = request.getfixturevalue(spec.executor)
    try:
        result = spec.target.run(executor, dict(spec.run))
        runs = _runs(spec, result)
        tests = _tests(spec)
        reports = {name: str(tests[name].get_failure_report()) for name, run in runs.items() if run.get("failures")}
        driver = default_driver_sync()
        gate = driver.run_coroutine(_gate(spec, driver)).result()
    except Exception as error:
        _store(request, spec, Outcome(error=error))
        raise
    return _store(request, spec, Outcome(runs, reports, gate))


def _async_fixtures() -> object:
    import pytest_asyncio

    class AsyncRun:
        @pytest_asyncio.fixture
        async def mcpjam_async_run(self, request: pytest.FixtureRequest) -> Outcome:
            """Runs an async suite once per session, on this item's loop."""
            spec = _spec(request)
            cached = _cached(request, spec)
            if cached is not None:
                return cached
            executor = request.getfixturevalue(spec.executor)
            try:
                result = await spec.target.run(executor, dict(spec.run))
                runs = _runs(spec, result)
                tests = _tests(spec)
                reports = {
                    name: str(await tests[name].get_failure_report())
                    for name, run in runs.items()
                    if run.get("failures")
                }
                gate = await _gate(spec, await default_driver())
            except Exception as error:
                _store(request, spec, Outcome(error=error))
                raise
            return _store(request, spec, Outcome(runs, reports, gate))

    return AsyncRun()


def _inconclusive(request: pytest.FixtureRequest, message: str) -> None:
    """Never green, and told apart from a failure in junitxml."""
    request.node.user_properties.append(("mcpjam_outcome", "inconclusive"))
    pytest.fail(f"Inconclusive: {message}", pytrace=False)


def check_item(item: Item, outcome: Outcome, request: pytest.FixtureRequest) -> None:
    """Passes, fails or reports inconclusive for one case or the gate."""
    if item.case is None:
        gate = outcome.gate or {}
        report: dict[str, Any] = gate.get("report") or {}
        text = str(gate.get("text", ""))
        if report.get("outcome") == "passed":
            return
        if report.get("outcome") == "incomplete":
            _inconclusive(request, text)
        pytest.fail(text or "The gate didn't pass.", pytrace=False)
    name = item.case.name
    run = outcome.runs.get(name)
    if run is None:
        pytest.fail(f'No result was recorded for eval case "{name}". The suite ran without it.', pytrace=False)
    iterations = int(run.get("iterations") or 0)
    if iterations == 0:
        _inconclusive(request, f'no iterations ran for eval case "{name}".')
    failures = int(run.get("failures") or 0)
    if failures == 0:
        return
    plural = "iteration" if iterations == 1 else "iterations"
    summary = f"{name}: {failures} of {iterations} {plural} failed."
    detail = outcome.reports.get(name, "")
    pytest.fail(f"{summary}\n\n{detail}" if detail else summary, pytrace=False)
