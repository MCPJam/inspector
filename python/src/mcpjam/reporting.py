"""Saving eval results to MCPJam: ``create_eval_run_reporter`` and
``upload_eval_artifact``. ``report_eval_results`` and
``report_eval_results_safely`` are generated as they are.

Results are ``EvalResultInput`` models or mappings, in snake_case or with the
engine's field names. Reporting reads ``MCPJAM_API_KEY``, ``MCPJAM_BASE_URL``
and ``MCPJAM_PROJECT_ID`` when the input doesn't name them.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from typing import Any, cast

from ._generated.protocol import (
    EvalResultInput,
    EvalRunReporterInput,
    EvalRunReporterMethods,
    UploadEvalArtifactInput,
)
from ._generated.protocol import upload_eval_artifact as _upload_eval_artifact
from ._runtime.callbacks import is_async
from ._runtime.driver import Driver
from ._runtime.remote import Remote, coerce


class EvalRunReporter(EvalRunReporterMethods):
    """Buffers results and uploads them as one MCPJam run. Mirrors ``EvalRunReporter``.

    ``add_from_run`` and ``add_from_suite_run`` take the ``EvalTest`` or
    ``EvalSuite`` whose last run to convert; a run result reaches Python as
    data, so the engine converts it where it ran.
    """

    def __init__(self, input: EvalRunReporterInput | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._input = input

    def _new_params(self) -> dict[str, Any]:
        return {"input": coerce(self._input, (EvalRunReporterInput,))}


def create_eval_run_reporter(input: EvalRunReporterInput | Mapping[str, Any]) -> EvalRunReporter:
    """A reporter for one run; the engine creates it on first use."""
    return EvalRunReporter(input)


def _results(value: Any) -> list[dict[str, Any]]:
    """A custom parser's results, with the engine's field names."""
    return [coerce(item, (EvalResultInput,)) for item in cast(list[Any], value)]


def _wire_parser(parse: Callable[..., Any]) -> Callable[..., Any]:
    if is_async(parse):
        coroutine = cast(Callable[..., Awaitable[Any]], parse)

        async def parse_async(artifact: Any) -> list[dict[str, Any]]:
            return _results(await coroutine(artifact))

        return parse_async

    def parse_sync(artifact: Any) -> list[dict[str, Any]]:
        return _results(parse(artifact))

    return parse_sync


async def upload_eval_artifact(input: UploadEvalArtifactInput | Mapping[str, Any]) -> Any:
    """Parses a JUnit XML, Jest JSON or Vitest JSON artifact and reports it.

    For ``format="custom"``, ``custom_parser`` turns the artifact into results;
    it may be ``async def``.
    """
    if isinstance(input, Mapping):
        prepared = dict(input)
        for key in ("custom_parser", "customParser"):
            parse = prepared.get(key)
            if callable(parse) and not isinstance(parse, Remote):
                prepared[key] = _wire_parser(cast(Callable[..., Any], parse))
        return await _upload_eval_artifact(prepared)
    parse = input.custom_parser
    if callable(parse) and not isinstance(parse, Remote):
        input = input.model_copy(update={"custom_parser": _wire_parser(cast(Callable[..., Any], parse))})
    return await _upload_eval_artifact(input)
