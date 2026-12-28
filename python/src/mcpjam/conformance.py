"""MCP protocol, OAuth, Apps and Tasks conformance, run by the engine.

Each ``run()`` returns a ``ConformanceResult``. Its ``data`` is the engine's
result, and ``result["passed"]`` reads from it. ``to_conformance_report``
turns a result into a ``ConformanceReport``, and the ``render_*`` functions
render that. Results and reports stay in the engine, so it reports on its
own objects, not on ones Python rebuilt.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from typing import Any, cast

from ._generated.protocol import (
    ConformanceReportMethods,
    ConformanceResultMethods,
    HttpServerConfig,
    MCPAppsConformanceConfigHttp,
    MCPAppsConformanceConfigStdio,
    MCPAppsConformanceSuiteConfig,
    MCPAppsConformanceSuiteMethods,
    MCPAppsConformanceTestMethods,
    MCPConformanceConfig,
    MCPConformanceSuiteConfig,
    MCPConformanceSuiteMethods,
    MCPConformanceTestMethods,
    MCPTasksConformanceConfigHttp,
    MCPTasksConformanceConfigStdio,
    MCPTasksConformanceTestMethods,
    OAuthConformanceConfig,
    OAuthConformanceSuiteConfig,
    OAuthConformanceSuiteMethods,
    OAuthConformanceTestMethods,
    OAuthReportOptions,
    RunConformanceConfig,
    StdioServerConfig,
)
from ._generated.protocol import run_conformance as _run_conformance
from ._runtime.driver import Driver
from ._runtime.remote import Remote, coerce
from .auth import prepare_server_config


class ConformanceReport(ConformanceReportMethods):
    """A suite's report. ``data`` holds it; ``report["passed"]`` reads it."""

    data: dict[str, Any]

    def __init__(self, data: Mapping[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = dict(data)

    def __getitem__(self, key: str) -> Any:
        return self.data[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self.data)

    def __len__(self) -> int:
        return len(self.data)


class ConformanceResult(ConformanceResultMethods):
    """A run's result. ``data`` holds it; ``result["passed"]`` reads it."""

    data: dict[str, Any]

    def __init__(self, data: Mapping[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = dict(data)

    def __getitem__(self, key: str) -> Any:
        return self.data[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self.data)

    def __len__(self) -> int:
        return len(self.data)

    async def to_report(self, options: OAuthReportOptions | Mapping[str, Any] | None = None) -> ConformanceReport:
        """``toConformanceReport`` for this result."""
        kept = cast(dict[str, Any], await super().to_report(options))
        return ConformanceReport(kept["data"], driver=self._driver, handle=kept["handle"])


class _Runner(Remote):
    """A conformance test or suite: created with a config, run once or more."""

    def __init__(self, config: Any, *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._config = config

    def _result(self, kept: Any) -> ConformanceResult:
        answer = cast(dict[str, Any], kept)
        return ConformanceResult(answer["data"], driver=self._driver, handle=answer["handle"])


class MCPConformanceTest(MCPConformanceTestMethods, _Runner):
    """Checks an MCP server against the protocol. Mirrors ``MCPConformanceTest``."""

    def __init__(self, config: MCPConformanceConfig | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (MCPConformanceConfig,))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class MCPConformanceSuite(MCPConformanceSuiteMethods, _Runner):
    """Several protocol runs against one server. Mirrors ``MCPConformanceSuite``."""

    def __init__(self, config: MCPConformanceSuiteConfig | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (MCPConformanceSuiteConfig,))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class OAuthConformanceTest(OAuthConformanceTestMethods, _Runner):
    """Runs one OAuth flow against an MCP server. Mirrors ``OAuthConformanceTest``.

    ``on_progress`` and an interactive ``auth``'s ``open_url`` are callbacks.
    """

    def __init__(self, config: OAuthConformanceConfig | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (OAuthConformanceConfig,))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class OAuthConformanceSuite(OAuthConformanceSuiteMethods, _Runner):
    """Several OAuth flows against one server. Mirrors ``OAuthConformanceSuite``."""

    def __init__(
        self, config: OAuthConformanceSuiteConfig | Mapping[str, Any], *, driver: Driver | None = None
    ) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (OAuthConformanceSuiteConfig,))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class MCPAppsConformanceTest(MCPAppsConformanceTestMethods, _Runner):
    """Checks an MCP App server's UI tools and resources. Mirrors ``MCPAppsConformanceTest``.

    ``config`` is a server config, either transport, plus ``check_ids``.
    """

    def __init__(self, config: Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        config = prepare_server_config(self._config)
        return {"config": coerce(config, (MCPAppsConformanceConfigStdio, MCPAppsConformanceConfigHttp))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class MCPAppsConformanceSuite(MCPAppsConformanceSuiteMethods, _Runner):
    """Several Apps runs against one ``target`` server. Mirrors ``MCPAppsConformanceSuite``."""

    def __init__(
        self, config: MCPAppsConformanceSuiteConfig | Mapping[str, Any], *, driver: Driver | None = None
    ) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        config = coerce(self._config, (MCPAppsConformanceSuiteConfig,))
        target = prepare_server_config(config["target"])
        config["target"] = coerce(target, (StdioServerConfig, HttpServerConfig))
        return {"config": config}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


class MCPTasksConformanceTest(MCPTasksConformanceTestMethods, _Runner):
    """Checks a server's task support: create, poll, cancel. Mirrors ``MCPTasksConformanceTest``.

    ``config`` is a server config, either transport, plus the Tasks options
    (``tool_name``, ``check_ids``, ``poll_timeout_ms`` and the rest).
    """

    def __init__(self, config: Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(config, driver=driver)

    def _new_params(self) -> dict[str, Any]:
        config = prepare_server_config(self._config)
        return {"config": coerce(config, (MCPTasksConformanceConfigStdio, MCPTasksConformanceConfigHttp))}

    async def run(self) -> ConformanceResult:
        return self._result(await super().run())


async def to_conformance_report(
    result: ConformanceResult, options: OAuthReportOptions | Mapping[str, Any] | None = None
) -> ConformanceReport:
    """The v1 report for a protocol or OAuth result."""
    return await result.to_report(options)


async def render_conformance_report_json(report: ConformanceReport) -> Any:
    return await report.render_json()


async def render_conformance_report_junit_xml(report: ConformanceReport) -> str:
    return str(await report.render_junit_xml())


async def run_conformance(config: RunConformanceConfig | Mapping[str, Any]) -> dict[str, Any]:
    """Runs the requested suites and pools their reports. ``result["reports"]``
    maps each suite to its ``ConformanceReport``."""
    result = cast(dict[str, Any], await _run_conformance(config))
    reports = cast(dict[str, dict[str, Any]], result.get("reports") or {})
    result["reports"] = {
        kind: ConformanceReport(kept["data"], driver=None, handle=kept["handle"]) for kind, kept in reports.items()
    }
    return result
