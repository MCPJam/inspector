/**
 * How an `assert` step grades around the case's pinned (`toolCall`) steps.
 *
 * A pinned call is a fixture: the case makes it, not the agent. Its transcript
 * entry is a one-line summary, because hosted `/stream` input must stay
 * text-only, so its result reaches grading through the executor state
 * (`StepExecutionState.pinnedCalls`) instead. Two kinds of assertion read it:
 *
 *   - A result-content assertion (`toolResultContains`, `toolResultMatches`,
 *     `toolResultMatchesSchema`) that names a tool the case pinned before it
 *     grades the result of the most recent pinned step's calls of that tool,
 *     and only those: one call for an authored `toolCall` step, every call of
 *     the tool for a prompt a frozen run replays. An earlier pinned read
 *     cannot rescue it, nor can the agent's own call of the tool, and a
 *     pinned call with nothing to grade (an error, no result, a blocked call)
 *     is missing evidence, never a pass.
 *   - `toolCalledAtLeastOnce` and `firstToolWas` describe the agent's path, so
 *     they read every call except the pinned ones.
 *
 * Every other assertion reads the transcript exactly as before, pinned calls
 * included. `toolResultSizeUnder` stays there too: it budgets what a model
 * was handed, and a pinned call hands a model nothing.
 * A declared output-schema check reads every pinned result, after the run too.
 */
import { checkRole, DECLARED_OUTPUT_SCHEMA, evaluatePredicates } from "@mcpjam/sdk/predicates";
import type { BuildTranscriptInput, IterationTranscript, Predicate } from "@mcpjam/sdk/predicates";
import { isWidgetAssertion, type TestStep, type ToolCallStep } from "@/shared/steps";
import type { PinnedCallEvidence } from "./pinned-turn";
import type { StepEngineOutcome, StepExecutionState } from "./step-executor";
import { callToolResultRow, toolCallFailure } from "./transcript-evidence";

/** Assertions about the agent's own path, which leave pinned calls out. */
export const AGENT_PATH_PREDICATE_KINDS: ReadonlySet<string> = new Set([
  "toolCalledAtLeastOnce",
  "firstToolWas",
]);

/** One `toolCall` step that ran, with what its call returned. */
export interface PinnedCallRecord extends PinnedCallEvidence {
  stepId: string;
  stepIndex: number;
  /** Turn ordinal (`stepTurnIndices`) whose bucket holds this step's calls. */
  turnOrdinal?: number;
  toolName: string;
  /** Where this step's own calls sit in `StepExecutionState.toolCalls`. */
  callIndices: number[];
}

/** Transcript channels one assertion reads in place of the snapshot's own. */
export type AssertionScope = Partial<
  Pick<BuildTranscriptInput, "toolCalls" | "toolResults" | "resultsCaptured">
>;

type GradingState = Pick<StepExecutionState, "toolCalls" | "pinnedCalls" | "reviewedToolChecks">;

// Only a required check after a call can replace the legacy render probe.
export function hasRequiredToolChecks(steps: TestStep[]): boolean {
  let called = false;
  let checked = false;
  for (const step of steps) {
    if (step.kind === "toolCall") {
      if (step.renderTimeoutMs !== undefined) return false;
      called = true;
    } else if (step.kind === "assert") {
      const check = step.assertion;
      if (isWidgetAssertion(check) || typeof check.type !== "string" || check.type.startsWith("widget")) return false;
      if (called && checkRole(check) === "gating") checked = true;
    } else {
      return false;
    }
  }
  return checked;
}

/**
 * Record a `toolCall` step once its outcome is applied. `callsBefore` is
 * `state.toolCalls.length` from just before that.
 */
export function recordPinnedCall(
  state: GradingState,
  args: {
    step: ToolCallStep;
    stepIndex: number;
    turnOrdinal?: number;
    outcome: StepEngineOutcome;
    callsBefore: number;
  },
): void {
  const { step, stepIndex, turnOrdinal, outcome, callsBefore } = args;
  const callIndices: number[] = [];
  for (let i = callsBefore; i < state.toolCalls.length; i++) {
    callIndices.push(i);
  }
  state.pinnedCalls.push({
    // A handler that reported no result leaves nothing to grade.
    isError: false,
    ...outcome.pinnedCall,
    stepId: step.id,
    stepIndex,
    ...(turnOrdinal !== undefined ? { turnOrdinal } : {}),
    toolName: step.toolName,
    callIndices,
  });
}

/** What `assertion` reads in place of the snapshot, or `{}` for the snapshot. */
export function assertionScope(
  state: GradingState,
  assertion: Predicate,
): AssertionScope {
  if (AGENT_PATH_PREDICATE_KINDS.has(assertion.type)) {
    const pinned = new Set(state.pinnedCalls.flatMap((c) => c.callIndices));
    return { toolCalls: state.toolCalls.filter((_, i) => !pinned.has(i)) };
  }
  if (
    assertion.type !== "toolResultContains" &&
    assertion.type !== "toolResultMatches" &&
    (assertion.type !== "toolResultMatchesSchema" || gradesPinnedResults(assertion))
  ) {
    return {};
  }
  // The public result check permits omitting the name. Never guess between calls.
  const latest = state.reviewedToolChecks && assertion.toolName === undefined &&
    state.pinnedCalls.length === 1
    ? state.pinnedCalls[0]
    : latestPinnedCall(state.pinnedCalls, assertion.toolName);
  if (!latest) return {};
  // A frozen run replays a prompt as one pinned call per recorded call, all
  // under the prompt's id, so the check reads every call of the tool that
  // step made, as a live run reads every call the prompt made.
  const graded = state.pinnedCalls.filter(
    (call) => call.stepId === latest.stepId && call.toolName === latest.toolName,
  );
  const rows = graded.flatMap((call) => {
    const row = call.isError
      ? undefined
      : callToolResultRow(call.toolName, call.result, call.toolCallId);
    return row ? [row] : [];
  });
  // A call with nothing to grade reads as an uncaptured result: the check
  // reports missing evidence instead of scoring without it, which `max: 0`
  // would pass.
  return rows.length === graded.length
    ? { toolResults: rows, resultsCaptured: true }
    : { toolResults: undefined, resultsCaptured: false };
}

/** Stored predicates are loosely typed; `evaluatePredicates` reports a malformed one. */
const gradesPinnedResults = (p: Predicate) => typeof p === "object" && p !== null &&
  p.type === "toolResultMatchesSchema" && p.schema === DECLARED_OUTPUT_SCHEMA;

/** Without these rows the declared check counts each pinned call as one that returned nothing. */
export function evaluateWithPinnedResults(
  transcript: IterationTranscript,
  predicates: readonly Predicate[],
  calls: readonly PinnedCallRecord[] = [],
) {
  const rows = calls.flatMap((call) => {
    const row = callToolResultRow(call.toolName, call.result, call.toolCallId, call.declaredServerKey);
    const failure = call.failureMessage && toolCallFailure({ type: "error-text", value: call.failureMessage }, call.toolName);
    return row ? [{ ...row, ...(failure ? { callFailure: failure } : {}) }] : [];
  });
  const withPinned = { ...transcript, toolResults: [...(transcript.toolResults ?? []), ...rows] };
  return predicates.flatMap((p) => evaluatePredicates(gradesPinnedResults(p) ? withPinned : transcript, [p]));
}

/** The most recent pinned call of `toolName`; none when no tool is named. */
function latestPinnedCall(
  calls: PinnedCallRecord[],
  toolName: string | undefined,
): PinnedCallRecord | undefined {
  if (toolName === undefined) return undefined;
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i];
    if (call?.toolName === toolName) return call;
  }
  return undefined;
}
