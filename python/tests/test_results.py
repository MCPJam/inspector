import pytest

from golden import golden_cases
from mcpjam import assert_call_tool_result, is_call_tool_result


@pytest.mark.parametrize(("value", "expected"), golden_cases("call-tool-result"))
def test_matches_the_engine(value: object, expected: bool) -> None:
    assert is_call_tool_result(value) is expected
    if expected:
        assert assert_call_tool_result(value) is value
    else:
        with pytest.raises(TypeError, match="was not a valid CallToolResult"):
            assert_call_tool_result(value, "MCP tool call result")
