"""Tool-call validators: Python ports of ``sdk/src/validators.ts``.

They take tool names (``PromptResult.tools_called()``) or tool calls
(``PromptResult.get_tool_calls()``: ``ToolCall`` models, or mappings with
``toolName`` and ``arguments``) and return a bool. The shared golden fixture
``validators`` checks each against the engine. For a structured result with
reasons, use ``evaluate_tool_calls``, which asks the engine.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any, cast

from ._generated.protocol import ToolCall

ToolCallLike = ToolCall | Mapping[str, Any]


def _name(call: ToolCallLike) -> str | None:
    if isinstance(call, ToolCall):
        return call.tool_name
    name = call.get("toolName", call.get("tool_name"))
    return name if isinstance(name, str) else None


def _arguments(call: ToolCallLike) -> Mapping[str, Any]:
    if isinstance(call, ToolCall):
        return call.arguments
    arguments = call.get("arguments")
    return cast(Mapping[str, Any], arguments) if isinstance(arguments, Mapping) else {}


def deep_equal(a: object, b: object) -> bool:
    """JSON equality as the engine compares: key order doesn't matter, and
    ``True`` never equals ``1`` (Python's ``==`` says it does)."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        left, right = cast(list[Any], a), cast(list[Any], b)
        return len(left) == len(right) and all(deep_equal(x, y) for x, y in zip(left, right, strict=True))
    if isinstance(a, Mapping) and isinstance(b, Mapping):
        left_map, right_map = cast(Mapping[str, Any], a), cast(Mapping[str, Any], b)
        return left_map.keys() == right_map.keys() and all(deep_equal(left_map[k], right_map[k]) for k in left_map)
    # Strings and null; a list or mapping against anything else is unequal.
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return a is None and b is None


def match_tool_calls(expected: Sequence[str], actual: Sequence[str]) -> bool:
    """The same tools, in the same order, and no others."""
    return list(expected) == list(actual)


def match_tool_calls_subset(expected: Sequence[str], actual: Sequence[str]) -> bool:
    """Every expected tool was called, in any order, among others."""
    return all(tool in actual for tool in expected)


def match_any_tool_call(expected: Sequence[str], actual: Sequence[str]) -> bool:
    """At least one expected tool was called; false when nothing is expected."""
    return any(tool in actual for tool in expected)


def match_tool_call_count(tool_name: str, actual: Sequence[str], count: int) -> bool:
    """``tool_name`` was called exactly ``count`` times."""
    return sum(1 for tool in actual if tool == tool_name) == count


def match_no_tool_calls(actual: Sequence[str]) -> bool:
    return len(actual) == 0


def match_tool_call_with_args(
    tool_name: str, expected_args: Mapping[str, Any], tool_calls: Sequence[ToolCallLike]
) -> bool:
    """A call to ``tool_name`` had exactly these arguments."""
    return any(_name(call) == tool_name and deep_equal(_arguments(call), expected_args) for call in tool_calls)


def match_tool_call_with_partial_args(
    tool_name: str, expected_args: Mapping[str, Any], tool_calls: Sequence[ToolCallLike]
) -> bool:
    """A call to ``tool_name`` had these arguments, among others."""
    for call in tool_calls:
        if _name(call) != tool_name:
            continue
        arguments = _arguments(call)
        if all(key in arguments and deep_equal(arguments[key], value) for key, value in expected_args.items()):
            return True
    return False


def match_tool_argument(tool_name: str, arg_key: str, expected_value: Any, tool_calls: Sequence[ToolCallLike]) -> bool:
    """A call to ``tool_name`` had ``arg_key`` equal to ``expected_value``."""
    return any(
        _name(call) == tool_name
        and arg_key in _arguments(call)
        and deep_equal(_arguments(call)[arg_key], expected_value)
        for call in tool_calls
    )


def match_tool_argument_with(
    tool_name: str, arg_key: str, predicate: Callable[[Any], bool], tool_calls: Sequence[ToolCallLike]
) -> bool:
    """A call to ``tool_name`` had an ``arg_key`` for which ``predicate`` is true."""
    return any(
        _name(call) == tool_name and arg_key in _arguments(call) and predicate(_arguments(call)[arg_key])
        for call in tool_calls
    )
