from collections.abc import Callable
from typing import Any

import pytest

from golden import golden_cases
from mcpjam import validators

#: The same named predicates as sdk/tests/golden-validators.test.ts.
PREDICATES: dict[str, Callable[[Any], bool]] = {
    "isString": lambda value: isinstance(value, str),
    "isPositive": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0,
    "isTrue": lambda value: value is True,
}

NAMES = {
    "matchToolCalls": validators.match_tool_calls,
    "matchToolCallsSubset": validators.match_tool_calls_subset,
    "matchAnyToolCall": validators.match_any_tool_call,
    "matchToolCallCount": validators.match_tool_call_count,
    "matchNoToolCalls": validators.match_no_tool_calls,
    "matchToolCallWithArgs": validators.match_tool_call_with_args,
    "matchToolCallWithPartialArgs": validators.match_tool_call_with_partial_args,
    "matchToolArgument": validators.match_tool_argument,
    "matchToolArgumentWith": validators.match_tool_argument_with,
}


@pytest.mark.parametrize(("case", "expected"), golden_cases("validators"))
def test_matches_the_engine(case: dict[str, Any], expected: bool) -> None:
    args = list(case["args"])
    if case["fn"] == "matchToolArgumentWith":
        args[2] = PREDICATES[args[2]]
    assert NAMES[case["fn"]](*args) is expected


def test_validators_accept_tool_call_models() -> None:
    from mcpjam import ToolCall

    calls = [ToolCall.model_validate({"toolName": "book", "arguments": {"seats": 2}})]
    assert validators.match_tool_argument("book", "seats", 2, calls)
    assert not validators.match_tool_argument("book", "seats", 2.5, calls)
