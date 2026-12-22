"""The events an eval run sends to ``on_event``. Mirrors ``EvalRunEvent``.

Pass ``on_event`` in the run options of ``EvalTest.run``, ``EvalSuite.run``,
``EvalSuite.run_with_client`` or ``run_suite_file``. A ``def`` callback runs on
a thread of its own and an ``async def`` callback on the caller's event loop.
Each event is a ``dict`` with the engine's camelCase keys, as results are.

The callback only watches: it receives copies, a raise becomes one entry in
``observerErrors`` (a suite file's ``warnings``), and the run waits for it
only once the run ends, for 10 seconds at most, then drops and counts the
events left. A ``def`` callback still running when the run returns keeps the
interpreter alive at exit. To stop early, cancel the task running the call:
the run sends ``runFinish`` with ``"aborted"`` and the call raises
``CancelledError``.

The events are a live view; the run's result is the record, and only
``runFinish`` says whether the run passed. Later versions may add event
types: ignore the ones you don't recognize.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any, Literal, NotRequired, TypedDict

IterationStatus = Literal[
    "pending", "running", "completed", "failed", "cancelled", "timed_out", "setup_failed", "skipped"
]
EvalRunTermination = Literal["completed", "aborted", "stopped", "errored"]


class EvalRunStartEvent(TypedDict):
    type: Literal["runStart"]
    runId: str
    time: str
    surface: Literal["sdk", "cli", "vitest"]
    plannedCases: int
    plannedIterations: int


class EvalIdentityEvent(TypedDict):
    """A suite file's MCPJam organization and project."""

    type: Literal["identity"]
    runId: str
    time: str
    organizationId: str
    projectId: str


class EvalSetupEvent(TypedDict):
    """A suite file's setup steps, before its first case."""

    type: Literal["setup"]
    runId: str
    time: str
    stage: Literal["connect", "discover", "credentials", "lease"]
    server: NotRequired[str]
    model: NotRequired[str]


class EvalCaseStartEvent(TypedDict):
    type: Literal["caseStart"]
    runId: str
    time: str
    caseId: str
    index: int
    total: int
    iterations: int
    client: NotRequired[str]


class EvalIterationStartEvent(TypedDict):
    type: Literal["iterationStart"]
    runId: str
    time: str
    caseId: str
    iterationNumber: int
    client: NotRequired[str]


class EvalTokens(TypedDict):
    input: int
    output: int
    total: int


class EvalExecutionFinishEvent(TypedDict):
    """One attempt's agent run finished; ``attempt`` is above 1 only with retries."""

    type: Literal["executionFinish"]
    runId: str
    time: str
    caseId: str
    iterationNumber: int
    client: NotRequired[str]
    status: IterationStatus
    attempt: int
    durationMs: float
    tokens: EvalTokens
    #: The attempt's trace, as the SDK uploads it; absent past the capture limit.
    trace: NotRequired[Any]
    error: NotRequired[str]


class EvalIterationFinishEvent(TypedDict):
    """Grading finished, as ``EvalTest`` graded the iteration."""

    type: Literal["iterationFinish"]
    runId: str
    time: str
    caseId: str
    iterationNumber: int
    client: NotRequired[str]
    status: IterationStatus
    passed: bool
    evaluatorResults: list[dict[str, Any]]
    error: NotRequired[str]
    completed: int
    total: int


class EvalCaseFinishEvent(TypedDict):
    type: Literal["caseFinish"]
    runId: str
    time: str
    caseId: str
    state: Literal["completed", "interrupted"]
    client: NotRequired[str]


class EvalRunIterationCounts(TypedDict):
    planned: int
    finished: int
    passed: int
    failed: int


class EvalRunFinishEvent(TypedDict):
    type: Literal["runFinish"]
    runId: str
    time: str
    termination: EvalRunTermination
    passed: bool
    iterations: EvalRunIterationCounts
    error: NotRequired[str]


EvalRunEvent = (
    EvalRunStartEvent
    | EvalIdentityEvent
    | EvalSetupEvent
    | EvalCaseStartEvent
    | EvalIterationStartEvent
    | EvalExecutionFinishEvent
    | EvalIterationFinishEvent
    | EvalCaseFinishEvent
    | EvalRunFinishEvent
)

#: What ``on_event`` takes: a ``def`` or an ``async def`` of one event.
OnEvent = Callable[[EvalRunEvent], None] | Callable[[EvalRunEvent], Awaitable[None]]
