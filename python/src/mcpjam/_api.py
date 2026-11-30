"""The public classes: generated protocol methods plus Python conveniences.

Each class mirrors its ``@mcpjam/sdk`` namesake with snake_case names.
Constructors are synchronous; the engine object is created on first use.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from typing import Any

from ._generated.protocol import (
    EvalExecutionContextMethods,
    EvalSuiteConfig,
    EvalSuiteMethods,
    EvalTestConfig,
    EvalTestMethods,
    HostExecutorMethods,
    HostRunnerConfig,
    HttpServerConfig,
    MCPClientManagerMethods,
    MCPClientManagerOptions,
    PromptOptions,
    PromptResultMethods,
    StdioServerConfig,
)
from ._runtime.callbacks import is_async
from ._runtime.driver import Driver
from ._runtime.remote import Remote, coerce
from .auth import prepare_server_config

ServerConfig = StdioServerConfig | HttpServerConfig | Mapping[str, Any]


class ToolList(Remote):
    """Tools from ``MCPClientManager.get_tools``; pass it to ``HostRunner``."""

    _kind = "ToolList"
    tools: list[dict[str, Any]]

    def __init__(self, tools: Sequence[dict[str, Any]], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.tools = list(tools)

    def __iter__(self) -> Iterator[dict[str, Any]]:
        return iter(self.tools)

    def __len__(self) -> int:
        return len(self.tools)

    def names(self) -> list[str]:
        return [str(tool.get("name")) for tool in self.tools]


class MCPClientManager(MCPClientManagerMethods):
    """Connects to MCP servers. Mirrors ``MCPClientManager`` in ``@mcpjam/sdk``."""

    def __init__(
        self,
        servers: Mapping[str, ServerConfig] | None = None,
        options: MCPClientManagerOptions | Mapping[str, Any] | None = None,
        *,
        driver: Driver | None = None,
    ) -> None:
        super().__init__(driver=driver)
        self._servers = dict(servers or {})
        self._options = options

    def _new_params(self) -> dict[str, Any]:
        return {
            "servers": {
                server_id: coerce(prepare_server_config(config), (StdioServerConfig, HttpServerConfig))
                for server_id, config in self._servers.items()
            },
            "options": coerce(self._options, (MCPClientManagerOptions,)) if self._options else None,
        }

    async def connect_to_server(self, server_id: str, config: ServerConfig) -> Any:
        """Connects ``server_id``. An HTTP config may hold an ``auth_provider``
        object and an ``on_unauthorized`` function (see ``mcpjam.auth``)."""
        return await super().connect_to_server(server_id, prepare_server_config(config))

    async def get_tools(self, server_ids: list[str] | None = None) -> ToolList:
        result = await super().get_tools(server_ids)
        return ToolList(result["tools"], driver=self._driver, handle=result["handle"])


class PromptResult(PromptResultMethods):
    """One prompt's result. ``data`` holds everything the engine returned."""

    data: dict[str, Any]
    text: str
    prompt: str

    def __init__(self, data: dict[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = data
        self.text = data.get("text", "")
        self.prompt = data.get("prompt", "")

    def get_tool_calls(self) -> list[dict[str, Any]]:
        return list(self.data.get("toolCalls", []))

    def tools_called(self) -> list[str]:
        return [str(call.get("toolName")) for call in self.get_tool_calls()]

    def has_tool_call(self, tool_name: str) -> bool:
        return tool_name in self.tools_called()

    def get_error(self) -> str | None:
        return self.data.get("error")


class _RunsPrompts(HostExecutorMethods):
    async def run(self, message: str, options: PromptOptions | Mapping[str, Any] | None = None) -> PromptResult:
        result = await super().run(message, options)
        return PromptResult(result["data"], driver=self._driver, handle=result["handle"])


class HostExecutor(_RunsPrompts):
    """The executor an ``EvalTest`` passes to ``execute``."""


class HostRunner(_RunsPrompts):
    """Runs prompts against an LLM with MCP tools. Mirrors ``HostRunner``."""

    _constructor_kind = "HostRunner"

    def __init__(self, config: HostRunnerConfig | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._config = config

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (HostRunnerConfig,))}


class EvalExecutionContext(EvalExecutionContextMethods):
    """The context an ``EvalTest`` passes to ``execute``."""


Execute = Callable[[HostExecutor, EvalExecutionContext], Awaitable[None] | None]


class EvalTest(EvalTestMethods):
    """One eval case. ``config["execute"]`` drives it. Mirrors ``EvalTest``."""

    _untimed = frozenset({"run"})

    def __init__(
        self,
        config: EvalTestConfig | Mapping[str, Any],
        *,
        driver: Driver | None = None,
        _adapter: Callable[[Any], Callable[[dict[str, Any]], Any]] | None = None,
    ) -> None:
        super().__init__(driver=driver)
        self._config = config
        self._adapter = _adapter

    def _new_params(self) -> dict[str, Any]:
        config = coerce(self._config, (EvalTestConfig,))
        config["execute"] = (self._adapter or self._adapt)(config["execute"])
        return {"config": config}

    def _adapt(self, execute: Execute) -> Callable[[dict[str, Any]], Any]:
        """Turns the driver's handles into Python objects for ``execute``."""

        driver = self._driver  # not self: the driver keeps this callback, and must not keep the test

        def objects(arg: dict[str, Any]) -> tuple[HostExecutor, EvalExecutionContext]:
            return (
                HostExecutor(driver=driver, handle=arg["executor"]["$handle"]),
                EvalExecutionContext(driver=driver, handle=arg["context"]["$handle"]),
            )

        if is_async(execute):

            async def run_async(arg: dict[str, Any]) -> None:
                outcome = execute(*objects(arg))
                if outcome is not None:
                    await outcome

            return run_async

        def run_sync(arg: dict[str, Any]) -> None:
            raise TypeError(
                "A plain-function execute needs the sync API (mcpjam.sync_api); with the async API, "
                "define execute with `async def`."
            )

        return run_sync


class EvalSuite(EvalSuiteMethods):
    """A group of eval cases that runs as one MCPJam run. Mirrors ``EvalSuite``."""

    _untimed = frozenset({"run"})

    def __init__(
        self, config: EvalSuiteConfig | Mapping[str, Any] | None = None, *, driver: Driver | None = None
    ) -> None:
        super().__init__(driver=driver)
        self._config = config

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (EvalSuiteConfig,)) if self._config else None}
