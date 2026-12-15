"""OAuth hooks for HTTP server configs: ``auth_provider`` and ``on_unauthorized``.

An ``auth_provider`` is any object with the ``OAuthClientProvider`` members
below, in snake_case. Its ``redirect_url``, ``client_metadata`` and
``client_metadata_url`` are read once, when the config is sent; its methods
are called back while the engine runs, and each may be a plain function or
``async def``. OAuth's own payloads (tokens, client information, client
metadata) keep their wire names, which are already snake_case.
"""

from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable, Mapping
from typing import Any, Protocol, cast

from pydantic import BaseModel

_REQUIRED = {
    "tokens": "tokens",
    "save_tokens": "saveTokens",
    "client_information": "clientInformation",
    "redirect_to_authorization": "redirectToAuthorization",
    "save_code_verifier": "saveCodeVerifier",
    "code_verifier": "codeVerifier",
}
_OPTIONAL = {
    "state": "state",
    "save_client_information": "saveClientInformation",
    "invalidate_credentials": "invalidateCredentials",
    "save_authorization_server_url": "saveAuthorizationServerUrl",
    "authorization_server_url": "authorizationServerUrl",
    "save_resource_url": "saveResourceUrl",
    "resource_url": "resourceUrl",
    "save_discovery_state": "saveDiscoveryState",
    "discovery_state": "discoveryState",
}


class OAuthClientProvider(Protocol):
    """The members every ``auth_provider`` needs. The optional ones (``state``,
    ``save_client_information``, ``invalidate_credentials``, the authorization
    server and resource URL pairs, and the discovery state pair) are used when
    present."""

    @property
    def redirect_url(self) -> str | None: ...

    @property
    def client_metadata(self) -> Mapping[str, Any]: ...

    def tokens(self, ctx: Any = None) -> Any: ...

    def save_tokens(self, tokens: dict[str, Any], ctx: Any = None) -> Any: ...

    def client_information(self, ctx: Any = None) -> Any: ...

    def redirect_to_authorization(self, authorization_url: str) -> Any: ...

    def save_code_verifier(self, code_verifier: str) -> Any: ...

    def code_verifier(self) -> Any: ...


def _fit(fn: Callable[..., Any]) -> Callable[..., Any]:
    """Drops trailing arguments a method doesn't take (the engine passes an
    optional context to some), keeping it async if it was."""
    try:
        parameters = list(inspect.signature(fn).parameters.values())
    except (TypeError, ValueError):
        return fn
    if any(p.kind is p.VAR_POSITIONAL for p in parameters):
        return fn
    limit = sum(p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD) for p in parameters)
    if inspect.iscoroutinefunction(fn):
        coroutine = cast(Callable[..., Awaitable[Any]], fn)

        async def fitted_async(*args: Any) -> Any:
            return await coroutine(*args[:limit])

        return fitted_async

    def fitted(*args: Any) -> Any:
        return fn(*args[:limit])

    return fitted


def provider_config(provider: object) -> dict[str, Any]:
    """The wire form of an ``auth_provider``: getter values plus callbacks."""
    methods: dict[str, Callable[..., Any]] = {}
    for name, wire in (_REQUIRED | _OPTIONAL).items():
        method = getattr(provider, name, None)
        if callable(method):
            methods[wire] = _fit(cast(Callable[..., Any], method))
        elif name in _REQUIRED:
            raise TypeError(f"auth_provider needs a {name}() method.")
    config: dict[str, Any] = {
        "clientMetadata": dict(cast(Mapping[str, Any], getattr(provider, "client_metadata", {}))),
        "methods": methods,
    }
    for name, wire in (("redirect_url", "redirectUrl"), ("client_metadata_url", "clientMetadataUrl")):
        value = getattr(provider, name, None)
        if value is not None:
            config[wire] = str(value)
    return config


def _access_token(result: object) -> dict[str, str]:
    if isinstance(result, Mapping):
        answer = cast(Mapping[str, Any], result)
        token = answer.get("access_token", answer.get("accessToken"))
        if isinstance(token, str):
            return {"accessToken": token}
    raise TypeError('on_unauthorized must return {"access_token": "<new token>"}.')


def refresh_handler(fn: Callable[..., Any]) -> Callable[..., Any]:
    """Wraps ``on_unauthorized`` so it can answer in snake_case."""
    if inspect.iscoroutinefunction(fn):
        coroutine = cast(Callable[..., Awaitable[Any]], fn)

        async def refresh_async(args: dict[str, Any]) -> dict[str, str]:
            return _access_token(await coroutine(args))

        return refresh_async

    def refresh(args: dict[str, Any]) -> dict[str, str]:
        return _access_token(fn(args))

    return refresh


def prepare_server_config(config: Any) -> Any:
    """Turns a config's provider object and refresh hook into their wire form."""
    if isinstance(config, BaseModel):
        # A typed config's provider is already wire-shaped; its hook still answers in snake_case.
        hook = getattr(config, "on_unauthorized", None)
        if callable(hook):
            return config.model_copy(update={"on_unauthorized": refresh_handler(cast(Callable[..., Any], hook))})
        return config
    if not isinstance(config, Mapping):
        return config
    prepared = dict(cast(Mapping[str, Any], config))
    for key in ("auth_provider", "authProvider"):
        provider = prepared.get(key)
        if provider is not None and not isinstance(provider, Mapping):
            prepared[key] = provider_config(provider)
    for key in ("on_unauthorized", "onUnauthorized"):
        hook = prepared.get(key)
        if callable(hook):
            prepared[key] = refresh_handler(cast(Callable[..., Any], hook))
    return prepared
