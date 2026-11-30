from typing import Any

import pytest

from golden import golden_cases, golden_probes
from mcpjam import PromptResult

PROBES = golden_probes("prompt-result")


@pytest.mark.parametrize(("data", "expected"), golden_cases("prompt-result"))
def test_accessors_match_the_engine(data: dict[str, Any], expected: dict[str, Any]) -> None:
    result = PromptResult(data)
    assert {
        "toolsCalled": result.tools_called(),
        "hasToolCall": [result.has_tool_call(name) for name in PROBES],
        "toolArguments": [result.get_tool_arguments(name) for name in PROBES],
        "hasError": result.has_error(),
        "error": result.get_error(),
        "latency": [result.e2e_latency_ms(), result.llm_latency_ms(), result.mcp_latency_ms()],
        "tokens": [result.total_tokens(), result.input_tokens(), result.output_tokens()],
        "userMessages": len(result.get_user_messages()),
        "assistantMessages": len(result.get_assistant_messages()),
        "toolMessages": len(result.get_tool_messages()),
        "widgetSnapshots": len(result.get_widget_snapshots()),
    } == expected


def test_an_error_result_mirrors_the_engines_factory() -> None:
    result = PromptResult.error("boom", 12, "hi", {"provider": "openai"})
    assert (result.has_error(), result.get_error(), result.prompt, result.text) == (True, "boom", "hi", "")
    assert result.get_latency().model_dump(by_alias=True) == {"e2eMs": 12, "llmMs": 0, "mcpMs": 0}
    assert result.data.provider == "openai"
    assert result.total_tokens() == 0


def test_an_error_result_refuses_metadata_the_engine_drops() -> None:
    with pytest.raises(ValueError, match="takes provider and model, not trace_id"):
        PromptResult.error("boom", metadata={"provider": "openai", "trace_id": "t1"})
