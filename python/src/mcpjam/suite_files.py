"""Running MCPJam suite files, and the engine helpers that go with them.

``run_suite_file`` runs a suite file the way ``mcpjam test`` does and returns
its result as data, except ``result["report"]``: a ``StructuredRunReport``
the engine keeps, which the ``render_*`` functions turn into JSON, JUnit XML,
HTML or a summary. MCPJam identity comes from ``MCPJAM_API_KEY``.
"""

from __future__ import annotations

import secrets
from collections.abc import Mapping
from typing import Any, cast

from ._generated.protocol import RunSuiteFileOptions, StructuredRunReportMethods
from ._generated.protocol import run_suite_file as _run_suite_file
from ._runtime.driver import Driver

#: ``mintCaseId``'s alphabet: 64 URL-safe characters, indexed by a byte's low 6 bits.
_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


class StructuredRunReport(StructuredRunReportMethods):
    """A suite-file run's report. ``data`` holds it as the engine validated it."""

    data: dict[str, Any]

    def __init__(self, data: Mapping[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = dict(data)


async def run_suite_file(source_text: str, options: RunSuiteFileOptions | Mapping[str, Any]) -> dict[str, Any]:
    """Runs a suite file's cases locally and decides them with the v2 verdict policy."""
    result = cast(dict[str, Any], await _run_suite_file(source_text, options))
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
