"""Python objects that stand for engine objects living in the driver.

A ``Remote`` creates its driver object lazily, on the first call, so
constructors stay synchronous like their TypeScript counterparts:
``MCPClientManager()`` returns at once, and the first ``await`` creates it.
"""

from __future__ import annotations

import asyncio
import atexit
import threading
from collections.abc import Callable, Mapping
from typing import Any, ClassVar, cast

from pydantic import BaseModel, ValidationError

from .driver import Driver

_default: Driver | None = None
_default_lock = threading.Lock()


async def default_driver() -> Driver:
    """The process-wide driver, started on first use and closed at exit."""
    if _default is not None and _default.exited is None:
        return _default
    return _adopt(await Driver.start())


def default_driver_sync() -> Driver:
    """``default_driver`` for code with no running event loop."""
    if _default is not None and _default.exited is None:
        return _default
    return _adopt(Driver.start_sync())


def _adopt(driver: Driver) -> Driver:
    global _default
    with _default_lock:
        if _default is not None and _default.exited is None:
            driver.close()
            return _default
        _default = driver
    atexit.register(driver.close)
    return driver


def close_default_driver() -> None:
    """Stops the process-wide driver; the next call starts a new one."""
    global _default
    with _default_lock:
        driver, _default = _default, None
    if driver is not None:
        driver.close()


def _unwrap_sync(value: Any) -> Any:
    """Replaces sync-API objects with the async objects they wrap, so models
    whose fields are typed ``Remote`` accept them."""
    inner = getattr(value, "_mcpjam_async", None)
    if isinstance(inner, Remote):
        return inner
    if isinstance(value, Mapping):
        return {key: _unwrap_sync(item) for key, item in cast(Mapping[Any, Any], value).items()}
    if isinstance(value, list):
        return [_unwrap_sync(item) for item in cast(list[Any], value)]
    return value


def coerce(value: Any, models: tuple[type[BaseModel], ...]) -> Any:
    """Validates a mapping against the first matching model and dumps it by alias.

    Remote objects and callables inside are left as they are; ``encode``
    turns them into wire references.
    """
    if isinstance(value, BaseModel):
        return value.model_dump(by_alias=True, exclude_none=True)
    if isinstance(value, Mapping) and models:
        mapping = cast(Mapping[str, Any], _unwrap_sync(value))
        errors: list[ValidationError] = []
        for model in models:
            try:
                return model.model_validate(mapping).model_dump(by_alias=True, exclude_none=True)
            except ValidationError as error:
                errors.append(error)
        raise errors[0]
    return cast(Any, value)


def _given(params: Mapping[str, Any]) -> dict[str, Any]:
    """A call's params without the arguments left as ``None`` (not passed)."""
    return {key: value for key, value in params.items() if value is not None}


async def encode(value: Any, driver: Driver) -> Any:
    """Turns Remote objects into handle refs and functions into callback refs.

    ``None`` inside a value is null: models have already left out the fields
    ``None`` stands for absence in (see ``_Model._keep_nulls``)."""
    # A sync-API wrapper stands for the async object it wraps.
    inner = getattr(value, "_mcpjam_async", None)
    if isinstance(inner, Remote):
        value = inner
    if isinstance(value, Remote):
        return await value.wire_ref(driver)
    if isinstance(value, BaseModel):
        return await encode(value.model_dump(by_alias=True, exclude_none=True), driver)
    if isinstance(value, Mapping):
        mapping = cast(Mapping[Any, Any], value)
        return {str(key): await encode(item, driver) for key, item in mapping.items()}
    if isinstance(value, (list, tuple)):
        items = cast(list[Any] | tuple[Any, ...], value)
        return [await encode(item, driver) for item in items]
    if callable(value):
        return driver.callbacks.register(value)
    return value


async def call_function(name: str, params: dict[str, Any]) -> Any:
    """Calls a stateless engine function (``functions.<name>``) on the default driver."""
    driver = await default_driver()
    return await driver.call(f"functions.{name}", await encode(_given(params), driver))


class Remote:
    """Base for objects backed by a driver handle."""

    _kind: ClassVar[str] = ""
    #: The class whose ``new`` creates this object, when it differs from
    #: ``_kind`` (a ``HostRunner`` is created as one but runs as a
    #: ``HostExecutor``).
    _constructor_kind: ClassVar[str | None] = None

    def __init__(self, *, driver: Driver | None = None, handle: str | None = None) -> None:
        self._driver = driver
        self._handle = handle
        self._creating: asyncio.Lock | None = None

    def _new_params(self) -> dict[str, Any]:
        """The params for ``<Kind>.new``. Classes the client creates override this."""
        raise TypeError(f"{type(self).__name__} objects come from the engine; they can't be created directly.")

    async def _driver_for_call(self) -> Driver:
        if self._driver is None:
            self._driver = await default_driver()
        return self._driver

    async def _ensure(self) -> str:
        if self._handle is not None:
            return self._handle
        if self._creating is None:
            self._creating = asyncio.Lock()
        async with self._creating:
            if self._handle is None:
                driver = await self._driver_for_call()
                params = await encode(_given(self._new_params()), driver)
                result = await driver.call(f"{self._constructor_kind or self._kind}.new", params)
                self._handle = str(result["handle"])
        return self._handle

    async def wire_ref(self, driver: Driver) -> dict[str, str]:
        """The ``{"$handle": ...}`` reference, creating the object if needed."""
        if self._driver is None:
            self._driver = driver
        elif self._driver is not driver:
            raise ValueError(f"This {type(self).__name__} belongs to another driver.")
        return {"$handle": await self._ensure()}

    async def _invoke(self, method: str, params: dict[str, Any]) -> Any:
        """Calls ``method`` (``Class.member``) on this object. The generated
        methods name their own class, since a ``HostRunner`` also answers
        ``HostExecutor`` methods."""
        handle = await self._ensure()
        driver = await self._driver_for_call()
        encoded = await encode(_given(params), driver)
        return await driver.call(method, {"self": {"$handle": handle}, **encoded})


AnyCallable = Callable[..., Any]
