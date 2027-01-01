"""Python objects that stand for engine objects living in the driver.

A ``Remote`` creates its driver object lazily, on the first call, so
constructors stay synchronous like their TypeScript counterparts:
``MCPClientManager()`` returns at once, and the first ``await`` creates it.

When the last Python object for a handle is collected, its handle and callbacks are released; a
``Remote`` keeps the ``Remote``s passed to its methods, which the engine may hold (a suite, its tests).
"""

from __future__ import annotations

import asyncio
import atexit
import contextlib
import threading
import weakref
from collections.abc import Generator, Iterator, Mapping
from contextvars import ContextVar
from typing import Any, ClassVar, cast

from pydantic import BaseModel, ValidationError

from .driver import Driver, refuse_running_loop

_default: Driver | None = None
_default_lock = threading.Lock()

#: The timeout for driver calls in this context; ``...`` is the driver's.
_timeout: ContextVar[float | None | object] = ContextVar("mcpjam_call_timeout", default=...)


@contextlib.contextmanager
def call_timeout(seconds: float | None | object) -> Generator[None, None, None]:
    """Caps the block's calls at ``seconds`` (``None``: no cap); a call Python stops waiting on goes on."""
    token = _timeout.set(seconds)
    try:
        yield
    finally:
        _timeout.reset(token)


async def default_driver() -> Driver:
    """The process-wide driver, started on first use, replaced once it exits."""
    if _default is not None and _default.exited is None:
        return _default
    dead = _take_dead()
    if dead is not None:
        await asyncio.get_running_loop().run_in_executor(None, dead.close)
    return _adopt(await Driver.start())


def default_driver_sync() -> Driver:
    """``default_driver`` for code with no running event loop."""
    # Refused before a driver starts: starting one would block the running loop.
    refuse_running_loop()
    if _default is not None and _default.exited is None:
        return _default
    dead = _take_dead()
    if dead is not None:
        dead.close()
    return _adopt(Driver.start_sync())


def _take_dead() -> Driver | None:
    """Detaches the default driver once it has exited, so a new one replaces it."""
    global _default
    with _default_lock:
        if _default is None or _default.exited is None:
            return None
        dead, _default = _default, None
    atexit.unregister(dead.close)
    return dead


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
        atexit.unregister(driver.close)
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


async def encode(value: Any, driver: Driver, owner: object = None) -> Any:
    """Turns Remote objects into handle refs and functions into callback refs,
    each kept until ``owner`` (a handle) is released, or with none, for good.

    ``None`` inside a value is null: models have already left out the fields
    ``None`` stands for absence in (see ``_Model._keep_nulls``)."""
    # A sync-API wrapper stands for the async object it wraps.
    inner = getattr(value, "_mcpjam_async", None)
    if isinstance(inner, Remote):
        value = inner
    if isinstance(value, Remote):
        return await value.wire_ref(driver)
    if isinstance(value, BaseModel):
        return await encode(value.model_dump(by_alias=True, exclude_none=True), driver, owner)
    if isinstance(value, Mapping):
        mapping = cast(Mapping[Any, Any], value)
        return {str(key): await encode(item, driver, owner) for key, item in mapping.items()}
    if isinstance(value, (list, tuple)):
        items = cast(list[Any] | tuple[Any, ...], value)
        return [await encode(item, driver, owner) for item in items]
    if callable(value):
        return driver.callbacks.register(value, owner)
    return value


def _remotes(value: Any) -> Iterator[Remote]:
    inner = getattr(value, "_mcpjam_async", None)
    if isinstance(inner, Remote):
        value = inner
    if isinstance(value, Remote):
        yield value
    elif isinstance(value, Mapping):
        for item in cast(Mapping[Any, Any], value).values():
            yield from _remotes(item)
    elif isinstance(value, (list, tuple)):
        for item in cast(list[Any] | tuple[Any, ...], value):
            yield from _remotes(item)


async def call_function(name: str, params: dict[str, Any]) -> Any:
    """Calls a stateless engine function (``functions.<name>``) on the default driver."""
    driver = await default_driver()
    encoded = await encode(_given(params), driver)
    timeout = _timeout.get()
    # The engine owns the run deadline, then closes listeners and returns the
    # interrupted report. A second 300-second driver timer would lose that report.
    config = encoded.get("config", {})
    if timeout is ... and (
        name == "runEventsConformance"
        or (name == "runConformance" and ("events" in config.get("suites", []) or "runTimeoutSeconds" in config))
    ):
        timeout = None
    return await driver.call(f"functions.{name}", encoded, timeout=timeout)


class Remote:
    """Base for objects backed by a driver handle."""

    _kind: ClassVar[str] = ""
    #: The class whose ``new`` creates this object, when it differs from
    #: ``_kind`` (a ``HostRunner`` is created as one but runs as a
    #: ``HostExecutor``).
    _constructor_kind: ClassVar[str | None] = None
    #: Members that wait without a cap by default: the engine owns run timeouts.
    _untimed: ClassVar[frozenset[str]] = frozenset()

    def __init__(self, *, driver: Driver | None = None, handle: str | None = None) -> None:
        self._driver = driver
        self._handle = handle
        self._creating: asyncio.Lock | None = None
        self._finalizer: weakref.finalize[..., Any] | None = None
        self._kept: dict[int, Remote] = {}  # passed to its methods; the engine may hold them
        self._attach()

    def _attach(self) -> None:
        """Counts this object against its handle, once the driver and handle are known."""
        if self._finalizer is not None or self._driver is None or self._handle is None:
            return
        self._driver.retain(self._handle)
        self._finalizer = weakref.finalize(self, self._driver.drop, self._handle)
        self._finalizer.atexit = False  # the driver closes at exit anyway

    def _new_params(self) -> dict[str, Any]:
        """The params for ``<Kind>.new``. Classes the client creates override this."""
        raise TypeError(f"{type(self).__name__} objects come from the engine; they can't be created directly.")

    async def _driver_for_call(self) -> Driver:
        if self._driver is None:
            self._driver = await default_driver()
            self._attach()
        return self._driver

    async def _ensure(self) -> str:
        if self._handle is not None:
            return self._handle
        if self._creating is None:
            self._creating = asyncio.Lock()
        async with self._creating:
            if self._handle is None:
                driver = await self._driver_for_call()
                placeholder = object()  # owns the callbacks until the handle is known
                try:
                    params = await encode(_given(self._new_params()), driver, placeholder)
                    result = await driver.call(
                        f"{self._constructor_kind or self._kind}.new", params, timeout=_timeout.get()
                    )
                except BaseException:
                    driver.callbacks.release_owner(placeholder)
                    raise
                self._handle = str(result["handle"])
                driver.callbacks.rebind(placeholder, self._handle)
                self._attach()
        return self._handle

    async def wire_ref(self, driver: Driver) -> dict[str, str]:
        """The ``{"$handle": ...}`` reference, creating the object if needed."""
        if self._driver is None:
            self._driver = driver
            self._attach()
        elif self._driver is not driver:
            raise ValueError(f"This {type(self).__name__} belongs to another driver.")
        return {"$handle": await self._ensure()}

    async def _invoke(self, method: str, params: dict[str, Any]) -> Any:
        """Calls ``method`` (``Class.member``) on this object. The generated
        methods name their own class, since a ``HostRunner`` also answers
        ``HostExecutor`` methods."""
        for kept in _remotes(params):
            self._kept[id(kept)] = kept
        handle = await self._ensure()
        driver = await self._driver_for_call()
        # The engine may keep a method's callbacks (a manager's collector), so they live as long as the object.
        encoded = await encode(_given(params), driver, handle)
        timeout = _timeout.get()
        if timeout is ... and method.rpartition(".")[2] in self._untimed:
            timeout = None
        return await driver.call(method, {"self": {"$handle": handle}, **encoded}, timeout=timeout)
