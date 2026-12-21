"""Running MCPJam suite files, and the engine helpers that go with them.

``run_suite_file`` runs a suite file the way ``mcpjam test`` does: on the
MCPJam app's eval engine when ``@mcpjam/eval-engine`` is installed where the
run starts, else on the SDK's own runner, with a warning (``MCPJAM_EVAL_ENGINE``
chooses). It returns its result as data, except ``result["report"]``: a ``StructuredRunReport``
the engine keeps, which the ``render_*`` functions turn into JSON, JUnit XML,
HTML or a summary. MCPJam identity comes from ``MCPJAM_API_KEY``; hosted
inference needs ``inference["resolve_mcpjam"]``.
"""

from __future__ import annotations

import inspect
import secrets
from collections.abc import Awaitable, Callable, Mapping
from typing import Any, cast

from ._generated.protocol import RunSuiteFileOptions, StructuredRunReportMethods
from ._generated.protocol import run_suite_file as _run_suite_file
from ._runtime.driver import Driver
from ._runtime.remote import coerce

#: ``mintCaseId``'s alphabet: 64 URL-safe characters, indexed by a byte's low 6 bits.
_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


class StructuredRunReport(StructuredRunReportMethods):
    """A suite-file run's report. ``data`` holds it as the engine validated it."""

    data: dict[str, Any]

    def __init__(self, data: Mapping[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = dict(data)


def _connection(answer: object) -> dict[str, Any]:
    """``resolve_mcpjam``'s answer in wire form, from snake_case or camelCase keys."""
    if not isinstance(answer, Mapping):
        raise TypeError("resolve_mcpjam must return a dict with base_url, project_id and get_auth.")
    given = cast(Mapping[str, Any], answer)

    def field(snake: str, camel: str) -> Any:
        return given.get(snake, given.get(camel))

    get_auth = field("get_auth", "getAuth")
    if not callable(get_auth):
        raise TypeError("resolve_mcpjam's get_auth must be a function that returns the current API key.")
    connection = {"baseUrl": field("base_url", "baseUrl"), "projectId": field("project_id", "projectId")}
    headers = given.get("headers")
    return {**connection, "getAuth": get_auth, **({"headers": headers} if headers is not None else {})}


def _resolver(fn: Callable[..., Any]) -> Callable[[], Any]:
    """Wraps ``resolve_mcpjam`` so it can answer in snake_case; sync stays sync."""
    if inspect.iscoroutinefunction(fn):
        coroutine = cast(Callable[[], Awaitable[Any]], fn)

        async def resolve_async() -> dict[str, Any]:
            return _connection(await coroutine())

        return resolve_async

    def resolve() -> dict[str, Any]:
        return _connection(fn())

    return resolve


async def run_suite_file(source_text: str, options: RunSuiteFileOptions | Mapping[str, Any]) -> dict[str, Any]:
    """Runs a suite file's cases locally and decides them with the v2 verdict policy.

    For MCPJam-hosted inference, pass ``inference={"resolve_mcpjam": fn}``: ``fn``
    returns ``{"base_url", "project_id", "get_auth"}``, where ``get_auth`` returns
    the current API key and is called for every model lease.
    """
    wire = cast(dict[str, Any], coerce(options, (RunSuiteFileOptions,)))
    inference = cast(dict[str, Any], wire.get("inference") or {})
    resolve = inference.get("resolveMcpjam")
    if callable(resolve):
        wire["inference"] = {**inference, "resolveMcpjam": _resolver(resolve)}
    result = cast(dict[str, Any], await _run_suite_file(source_text, wire))
    report = cast(dict[str, Any], result["report"])
    result["report"] = StructuredRunReport(report["data"], driver=None, handle=report["handle"])
    return result


async def render_structured_run_json(report: StructuredRunReport) -> Any:
    return await report.render_json()


async def render_structured_run_junit_xml(report: StructuredRunReport) -> str:
    return str(await report.render_junit_xml())


async def render_structured_run_html(report: StructuredRunReport) -> str:
    return str(await report.render_html())


async def format_local_eval_run_summary(report: StructuredRunReport) -> str:
    return str(await report.format_local_summary())


def mint_case_id() -> str:
    """A fresh case id: ``c_`` and 21 URL-safe characters of CSPRNG entropy.

    Mint one once and commit it; an id regenerated on every run isn't an identity.
    """
    return "c_" + "".join(_ALPHABET[byte & 63] for byte in secrets.token_bytes(21))


def is_call_tool_result_error(result: object) -> bool:
    """True when a tool call's result says ``isError: true``."""
    return isinstance(result, Mapping) and cast(Mapping[str, Any], result).get("isError") is True
