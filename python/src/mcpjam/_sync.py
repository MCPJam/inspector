"""Support for the generated sync API (``_generated/sync_api.py``).

A sync object wraps its async twin. Each blocking method runs the async
method's coroutine on the driver's private loop while the calling thread
waits, so the caller's thread must not have a running event loop.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable, Coroutine
from typing import Any, Generic, Self, TypeVar

from ._runtime.driver import Driver
from ._runtime.remote import Remote, default_driver_sync

_Async = TypeVar("_Async", bound=Remote)
_Result = TypeVar("_Result")
_Wrapped = TypeVar("_Wrapped", bound="SyncObject[Any]")


class SyncObject(Generic[_Async]):
    """Base of the sync classes. ``encode`` sends the wrapped async object."""

    def __init__(self, inner: _Async, driver: Driver | None) -> None:
        # The attribute name is what ``encode`` looks for, so a sync object
        # nested in a config (a ToolList, a manager) still goes out as a handle.
        self._mcpjam_async = inner
        self._driver = driver

    @classmethod
    def _wrap(cls, inner: _Async, driver: Driver | None) -> Self:
        return wrap(cls, inner, driver)

    def _wrap_optional(self, cls: type[_Wrapped], inner: Any) -> _Wrapped | None:
        return None if inner is None else cls._wrap(inner, self._driver)

    def _wrap_list(self, cls: type[_Wrapped], inners: list[Any]) -> list[_Wrapped]:
        return [cls._wrap(inner, self._driver) for inner in inners]

    def _run(self, coroutine: Coroutine[Any, Any, _Result]) -> _Result:
        # An object a factory made (PromptResult.error) has no driver until used.
        if self._driver is None:
            self._driver = default_driver_sync()
        # Refused on a thread whose event loop is running (see Driver.block_on).
        return self._driver.block_on(coroutine)

    @staticmethod
    def _remote(value: SyncObject[Any]) -> Remote:
        return unwrap(value)

    @staticmethod
    def _execute_adapter(driver: Driver) -> Callable[[Any], Callable[[dict[str, Any]], None]]:
        """Gives a sync ``execute`` sync objects; it runs on a thread of its own."""
        from ._api import EvalExecutionContext as AsyncContext
        from ._api import HostExecutor as AsyncExecutor
        from ._generated.sync_api import EvalExecutionContext, HostExecutor

        def adapt(execute: Callable[[HostExecutor, EvalExecutionContext], None]) -> Callable[[dict[str, Any]], None]:
            if inspect.iscoroutinefunction(execute):
                raise TypeError("The sync API's execute is a plain function; use mcpjam (async) for async def.")

            def run(arg: dict[str, Any]) -> None:
                executor = AsyncExecutor(driver=driver, handle=arg["executor"]["$handle"])
                context = AsyncContext(driver=driver, handle=arg["context"]["$handle"])
                execute(HostExecutor._wrap(executor, driver), EvalExecutionContext._wrap(context, driver))

            return run

        return adapt


def wrap(cls: type[_Wrapped], inner: Any, driver: Driver | None) -> _Wrapped:
    """The sync object of class ``cls`` for the async object ``inner``."""
    wrapped = cls.__new__(cls)
    # A generated class's own __init__ takes its constructor's arguments, so
    # the attributes are set as SyncObject.__init__ sets them.
    object.__setattr__(wrapped, "_mcpjam_async", inner)
    object.__setattr__(wrapped, "_driver", driver)
    return wrapped


def unwrap(value: SyncObject[Any]) -> Remote:
    """The async object a sync argument stands for."""
    inner: object = getattr(value, "_mcpjam_async", None)
    if not isinstance(inner, Remote):
        raise TypeError(f"Expected an mcpjam.sync_api object, got {type(value).__name__}.")
    return inner
