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
    HostRunnerMethods,
    HostRunnerOptions,
    HttpServerConfig,
    LatencyBreakdown,
    MCPClientManagerMethods,
    MCPClientManagerOptions,
    PromptOptions,
    PromptResultData,
    PromptResultMethods,
    StdioServerConfig,
    StopCondition,
    TokenUsage,
    ToolCall,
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
    """One prompt's result. Mirrors ``PromptResult``.

    ``data`` holds everything the engine returned; the accessors read it in
    Python, and ``to_eval_result`` asks the engine.
    """

    data: PromptResultData
    text: str
    prompt: str

    def __init__(
        self, data: PromptResultData | Mapping[str, Any], *, driver: Driver | None = None, handle: str | None = None
    ) -> None:
        super().__init__(driver=driver, handle=handle)
        self.data = data if isinstance(data, PromptResultData) else PromptResultData.model_validate(data)
        self.text = self.data.text
        self.prompt = self.data.prompt
        self._error_params: dict[str, Any] | None = None

    def _new_params(self) -> dict[str, Any]:
        if self._error_params is None:
            raise TypeError("Only PromptResult.error() results are created in Python; others come from run().")
        return self._error_params

    @classmethod
    def error(
        cls,
        error: str,
        latency: LatencyBreakdown | Mapping[str, float] | float = 0,
        prompt: str = "",
        metadata: Mapping[str, str] | None = None,
    ) -> PromptResult:
        """A failed result, as ``PromptResult.error`` builds one; for mocks and tests.

        ``metadata`` takes ``provider`` and ``model``, the keys the engine keeps;
        any other key raises ``ValueError`` here rather than on first use."""
        unknown = sorted(set(metadata or {}) - {"provider", "model"})
        if unknown:
            raise ValueError(f"PromptResult.error metadata takes provider and model, not {', '.join(unknown)}.")
        if isinstance(latency, (int, float)):
            breakdown = {"e2eMs": latency, "llmMs": 0, "mcpMs": 0}
        else:
            breakdown = coerce(latency, (LatencyBreakdown,))
        extra = dict(metadata or {})
        result = cls(
            {
                "prompt": prompt,
                "messages": [],
                "text": "",
                "toolCalls": [],
                "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0},
                "latency": breakdown,
                "error": error,
                **{key: extra[key] for key in ("provider", "model") if key in extra},
            }
        )
        result._error_params = {"error": error, "latency": breakdown, "prompt": prompt, "metadata": extra or None}
        return result

    def get_prompt(self) -> str:
        return self.data.prompt

    def get_messages(self) -> list[dict[str, Any]]:
        return list(self.data.messages)

    def _messages(self, role: str) -> list[dict[str, Any]]:
        return [message for message in self.data.messages if message.get("role") == role]

    def get_user_messages(self) -> list[dict[str, Any]]:
        return self._messages("user")

    def get_assistant_messages(self) -> list[dict[str, Any]]:
        return self._messages("assistant")

    def get_tool_messages(self) -> list[dict[str, Any]]:
        return self._messages("tool")

    def e2e_latency_ms(self) -> float:
        return self.data.latency.e2e_ms

    def llm_latency_ms(self) -> float:
        return self.data.latency.llm_ms

    def mcp_latency_ms(self) -> float:
        return self.data.latency.mcp_ms

    def get_latency(self) -> LatencyBreakdown:
        return self.data.latency.model_copy()

    def tools_called(self) -> list[str]:
        return [call.tool_name for call in self.data.tool_calls]

    def has_tool_call(self, tool_name: str) -> bool:
        return any(call.tool_name == tool_name for call in self.data.tool_calls)

    def get_tool_calls(self) -> list[ToolCall]:
        return list(self.data.tool_calls)

    def get_tool_arguments(self, tool_name: str) -> dict[str, Any] | None:
        """The arguments of the first call to ``tool_name``, or None."""
        return next((call.arguments for call in self.data.tool_calls if call.tool_name == tool_name), None)

    def total_tokens(self) -> int:
        return self.data.usage.total_tokens

    def input_tokens(self) -> int:
        return self.data.usage.input_tokens

    def output_tokens(self) -> int:
        return self.data.usage.output_tokens

    def get_usage(self) -> TokenUsage:
        return self.data.usage.model_copy()

    def get_widget_snapshots(self) -> list[dict[str, Any]]:
        return list(self.data.widget_snapshots or [])

    def has_error(self) -> bool:
        return self.data.error is not None

    def get_error(self) -> str | None:
        return self.data.error


def has_tool_call(tool_name: str) -> StopCondition:
    """A ``stop_when`` condition: stop after the step that calls ``tool_name``."""
    return StopCondition.model_validate({"kind": "hasToolCall", "toolName": tool_name})


def step_count_is(step_count: int) -> StopCondition:
    """A ``stop_when`` condition: stop after ``step_count`` steps."""
    return StopCondition.model_validate({"kind": "stepCountIs", "stepCount": step_count})


class _RunsPrompts(HostExecutorMethods):
    async def run(self, message: str, options: PromptOptions | Mapping[str, Any] | None = None) -> PromptResult:
        result = await super().run(message, options)
        return PromptResult(result["data"], driver=self._driver, handle=result["handle"])


class HostExecutor(_RunsPrompts):
    """The executor an ``EvalTest`` passes to ``execute``."""


class HostRunner(HostRunnerMethods, _RunsPrompts):
    """Runs prompts against an LLM with MCP tools. Mirrors ``HostRunner``."""

    _constructor_kind = "HostRunner"

    def __init__(self, config: HostRunnerConfig | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._config = config

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (HostRunnerConfig,))}

    async def with_options(self, options: HostRunnerOptions | Mapping[str, Any]) -> HostRunner:
        """A new runner with ``options`` replacing this one's; this one is unchanged."""
        result = await super().with_options(options)
        runner = HostRunner.__new__(HostRunner)
        Remote.__init__(runner, driver=self._driver, handle=result["handle"])
        runner._config = {}
        # The clone shares this runner's manager and callbacks, which this runner keeps alive.
        runner._kept[id(self)] = self
        return runner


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
        # A copy, so a later edit to the caller's config can't rename a registered test.
        self._config = dict(config) if isinstance(config, Mapping) else config.model_copy()
        self._adapter = _adapter

    @property
    def name(self) -> str:
        """The test's name, from its config."""
        if isinstance(self._config, Mapping):
            return str(self._config.get("name", ""))
        return self._config.name

    @property
    def id(self) -> str:
        """The case's declared id, its identity across renames. Mirrors ``getId()``."""
        if isinstance(self._config, Mapping):
            return str(self._config.get("id", ""))
        return self._config.id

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
    """A group of eval cases that runs as one MCPJam run. Mirrors ``EvalSuite``.

    ``add`` is synchronous, as in TypeScript, so a test module can build a
    suite at import time. The driver learns of added cases before the suite's
    next driver call.
    """

    _untimed = frozenset({"run"})

    def __init__(
        self, config: EvalSuiteConfig | Mapping[str, Any] | None = None, *, driver: Driver | None = None
    ) -> None:
        super().__init__(driver=driver)
        self._config = config
        self._tests: list[EvalTest] = []
        self._unsent: list[EvalTest] = []
        self._running = False

    def _new_params(self) -> dict[str, Any]:
        return {"config": coerce(self._config, (EvalSuiteConfig,)) if self._config else None}

    def add(self, test: Remote) -> None:
        """Adds a case. Raises, as TypeScript does, on a duplicate name or id
        or while the suite runs."""
        if not isinstance(test, EvalTest):
            raise TypeError(f"EvalSuite.add takes an EvalTest, not {type(test).__name__}.")
        if self._running:
            raise RuntimeError("Cannot add cases while the suite is running")
        if any(existing.name == test.name for existing in self._tests):
            raise ValueError(f'Test with name "{test.name}" already exists in suite')
        for existing in self._tests:
            if existing.id == test.id:
                raise ValueError(
                    f'Test with id "{test.id}" already exists in suite (as "{existing.name}"). '
                    "A case id is its identity — give this one its own."
                )
        self._tests.append(test)
        self._unsent.append(test)

    async def _send_added(self) -> None:
        while self._unsent:
            await self._add(self._unsent.pop(0))

    async def _invoke(self, method: str, params: dict[str, Any]) -> Any:
        # `_add` itself mustn't flush, or nested flushes would send cases out of order.
        if method != "EvalSuite._add":
            await self._send_added()
        if method != "EvalSuite.run":
            return await super()._invoke(method, params)
        self._running = True
        try:
            return await super()._invoke(method, params)
        finally:
            self._running = False

    async def wire_ref(self, driver: Driver) -> dict[str, str]:
        ref = await super().wire_ref(driver)
        await self._send_added()
        return ref

    def get(self, name: str) -> EvalTest | None:
        """The test added under ``name``, or None."""
        return next((test for test in self._tests if test.name == name), None)

    def get_all(self) -> list[EvalTest]:
        return list(self._tests)

    def size(self) -> int:
        return len(self._tests)
