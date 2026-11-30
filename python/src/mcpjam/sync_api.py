"""The synchronous API: the same classes as ``mcpjam``, with blocking methods.

Each call runs on the driver's private loop while the calling thread waits,
so it can't come from a thread whose event loop is running (it raises
``SyncCallInLoopError``; await the async API there instead).
Callbacks you pass (``execute``, an MRTR collector) are plain functions; each
runs on a thread of its own, so one may call back into this API while other
calls wait, at any concurrency.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable, Mapping
from typing import Any

from ._api import EvalExecutionContext as _AsyncContext
from ._api import EvalSuite as _AsyncSuite
from ._api import EvalTest as _AsyncTest
from ._api import HostExecutor as _AsyncExecutor
from ._api import HostRunner as _AsyncRunner
from ._api import MCPClientManager as _AsyncManager
from ._api import PromptResult as _AsyncPromptResult
from ._api import ToolList as _AsyncToolList
from ._generated.protocol import (
    EvalSuiteConfig,
    EvalTestConfig,
    HostRunnerConfig,
    MCPClientManagerNewOptions,
)
from ._runtime.driver import Driver
from ._runtime.remote import Remote, default_driver_sync


class _Sync:
    """Wraps an async-API object; coroutine methods become blocking calls."""

    _mcpjam_async: Remote

    def __init__(self, inner: Remote, driver: Driver) -> None:
        object.__setattr__(self, "_mcpjam_async", inner)
        object.__setattr__(self, "_mcpjam_driver", driver)

    def __getattr__(self, name: str) -> Any:
        attribute = getattr(self._mcpjam_async, name)
        if not inspect.iscoroutinefunction(attribute):
            return attribute
        driver: Driver = object.__getattribute__(self, "_mcpjam_driver")

        def blocking(*args: Any, **kwargs: Any) -> Any:
            return _wrap(driver.block_on(attribute(*args, **kwargs)), driver)

        return blocking


def _wrap(value: Any, driver: Driver) -> Any:
    wrappers: dict[type[Remote], type[_Sync]] = {
        _AsyncPromptResult: PromptResult,
        _AsyncToolList: ToolList,
        _AsyncExecutor: HostExecutor,
    }
    wrapper = wrappers.get(type(value)) if isinstance(value, Remote) else None
    return wrapper(value, driver) if wrapper else value


class ToolList(_Sync):
    """Tools from ``MCPClientManager.get_tools``."""

    def __iter__(self) -> Any:
        return iter(self._mcpjam_async)  # type: ignore[call-overload]

    def __len__(self) -> int:
        return len(self._mcpjam_async)  # type: ignore[arg-type]


class PromptResult(_Sync):
    """One prompt's result."""


class HostExecutor(_Sync):
    """The executor an ``EvalTest`` passes to ``execute``."""


class EvalExecutionContext(_Sync):
    """The context an ``EvalTest`` passes to ``execute``."""


class MCPClientManager(_Sync):
    def __init__(
        self,
        servers: Mapping[str, Any] | None = None,
        options: MCPClientManagerNewOptions | Mapping[str, Any] | None = None,
    ) -> None:
        driver = default_driver_sync()
        super().__init__(_AsyncManager(servers, options, driver=driver), driver)


class HostRunner(_Sync):
    def __init__(self, config: HostRunnerConfig | Mapping[str, Any]) -> None:
        driver = default_driver_sync()
        super().__init__(_AsyncRunner(config, driver=driver), driver)


SyncExecute = Callable[[HostExecutor, EvalExecutionContext], None]


class EvalTest(_Sync):
    """``config["execute"]`` is a plain function taking sync objects."""

    def __init__(self, config: EvalTestConfig | Mapping[str, Any]) -> None:
        driver = default_driver_sync()

        def adapt(execute: SyncExecute) -> Callable[[dict[str, Any]], None]:
            if inspect.iscoroutinefunction(execute):
                raise TypeError("The sync API's execute is a plain function; use mcpjam (async) for async def.")

            def run(arg: dict[str, Any]) -> None:
                execute(
                    HostExecutor(_AsyncExecutor(driver=driver, handle=arg["executor"]["$handle"]), driver),
                    EvalExecutionContext(_AsyncContext(driver=driver, handle=arg["context"]["$handle"]), driver),
                )

            return run

        super().__init__(_AsyncTest(config, driver=driver, _adapter=adapt), driver)


class EvalSuite(_Sync):
    def __init__(self, config: EvalSuiteConfig | Mapping[str, Any] | None = None) -> None:
        driver = default_driver_sync()
        super().__init__(_AsyncSuite(config, driver=driver), driver)


__all__ = [
    "EvalExecutionContext",
    "EvalSuite",
    "EvalTest",
    "HostExecutor",
    "HostRunner",
    "MCPClientManager",
    "PromptResult",
    "ToolList",
]
