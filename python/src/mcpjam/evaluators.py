"""Evaluators for ``EvalTest`` and ``EvalSuite``, built as descriptors.

``assertion`` and ``judge`` take the same input as their ``@mcpjam/sdk``
namesakes, with the engine's field names (``{"type": "noToolErrors"}``), and
the engine builds and validates them. ``evaluator`` wraps your own
``evaluate`` function; it is called with each iteration's evidence and
answers ``{"kind": "scored", "score": ...}``, ``{"kind": "skipped"}`` or
``{"kind": "not_applicable"}``.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from ._generated.protocol import (
    EvaluatorDefinition,
    EvaluatorDescriptorAssertion,
    EvaluatorDescriptorCustom,
    EvaluatorDescriptorJudge,
)


def assertion(input: Mapping[str, Any]) -> EvaluatorDescriptorAssertion:
    """A deterministic check, such as ``assertion({"type": "noToolErrors"})``."""
    return EvaluatorDescriptorAssertion.model_validate({"kind": "assertion", "input": dict(input)})


def judge(options: Mapping[str, Any]) -> EvaluatorDescriptorJudge:
    """An LLM judge: ``id``, ``model`` and ``apiKey``, plus a rubric or prompt."""
    return EvaluatorDescriptorJudge.model_validate({"kind": "judge", "options": dict(options)})


def evaluator(
    definition: EvaluatorDefinition | Mapping[str, Any],
    evaluate: Callable[..., Any],
    *,
    timeout_ms: int | None = None,
) -> EvaluatorDescriptorCustom:
    """Your own evaluator. ``evaluate`` may be a plain function or ``async def``."""
    return EvaluatorDescriptorCustom.model_validate(
        {
            "kind": "custom",
            "definition": definition,
            "evaluate": evaluate,
            **({"timeoutMs": timeout_ms} if timeout_ms is not None else {}),
        }
    )
