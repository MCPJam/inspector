import {
  evaluateToolCalls,
  findToolCallRetries,
  isSkillToolName,
  markFailedToolCalls,
  resolveExtrasCap,
  type EvalMatchOptions,
  type EvalToolCallMatchResult,
  type EvalToolCallRetry,
  type ToolCall,
  type ToolErrorRecord,
  type ArgumentMismatch,
} from "@/shared/eval-matching";
import { isPinnedTurn, type PromptTurn } from "@/shared/steps";

export type { ToolCall };

/**
 * Extra context threaded from the runner into multi-turn matching.
 * `skillToolsActive` is true when the prepared tool set advertised skill tools
 * (see `hasSkillTools`); it gates the skill-call exemption below.
 */
export type EvalMatchContext = {
  skillToolsActive?: boolean;
  /**
   * MCPJam's own MCP resource tools in the prepared tool set (see
   * `builtInMcpResourceToolNames`). Calls to them are exempt like skill calls.
   * A server's own tool of the same name is not listed, so it still counts.
   */
  mcpResourceToolNames?: readonly string[];
  /**
   * Tool failures recorded over the iteration. A call one of them names by
   * `toolCallId` is graded as failed, so an identical call after it is a retry
   * of that call rather than an extra. Absent ⇒ no call is known to have failed.
   */
  toolErrors?: ReadonlyArray<Pick<ToolErrorRecord, "toolCallId">>;
};

/**
 * When skills are active, a skill tool call (`loadSkill` / file tools, or
 * `listSkills` in a stored trace) is
 * agent housekeeping, not a task action — so it must not be counted against a
 * turn's tool-call expectations (else a `maxExtraToolCalls: 0` turn fails merely
 * because the model discovered/loaded a skill). The same goes for a call to one
 * of MCPJam's own MCP resource tools. Returns the calls the matcher
 * should see: exempt calls are dropped UNLESS the turn explicitly NAMES that
 * tool in `expectedToolCalls` (so a skill-CI case can still assert
 * `loadSkill`). The caller keeps the UNFILTERED list for trace/judge/adherence.
 */
function filterExemptCalls(
  actualToolCalls: ToolCall[],
  expectedToolCalls: ToolCall[],
  isExempt: (toolName: string) => boolean,
): ToolCall[] {
  const expectedNames = new Set(expectedToolCalls.map((c) => c.toolName));
  return actualToolCalls.filter(
    (c) => !isExempt(c.toolName) || expectedNames.has(c.toolName),
  );
}

export type UsageTotals = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Reasoning tokens (part of `outputTokens`). Absent when never reported. */
  reasoningTokens?: number;
  /** Prompt-cache reads (part of `inputTokens`). Absent when never reported. */
  cachedInputTokens?: number;
};

const USAGE_BREAKDOWN_KEYS = ["reasoningTokens", "cachedInputTokens"] as const;

/**
 * Adds `delta` into `target` in place. The three totals always sum (a missing
 * side counts as zero, as before); the reasoning / cached breakdown is summed
 * only once some turn reported it, so "never reported" stays absent rather
 * than turning into a confident zero.
 */
export function addUsageTotals(
  target: UsageTotals,
  delta: UsageTotals | null | undefined,
): void {
  target.inputTokens = (target.inputTokens ?? 0) + (delta?.inputTokens ?? 0);
  target.outputTokens = (target.outputTokens ?? 0) + (delta?.outputTokens ?? 0);
  target.totalTokens = (target.totalTokens ?? 0) + (delta?.totalTokens ?? 0);
  for (const key of USAGE_BREAKDOWN_KEYS) {
    const value = delta?.[key];
    if (typeof value === "number") target[key] = (target[key] ?? 0) + value;
  }
}

/** A detached copy of `usage`, keeping the breakdown fields only when set. */
export function copyUsageTotals(usage: UsageTotals): UsageTotals {
  const copy: UsageTotals = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
  };
  for (const key of USAGE_BREAKDOWN_KEYS) {
    if (typeof usage[key] === "number") copy[key] = usage[key];
  }
  return copy;
}

export type EvaluationResult = {
  expectedToolCalls: ToolCall[];
  toolsCalled: ToolCall[];
  missing: ToolCall[];
  unexpected: ToolCall[];
  argumentMismatches: ArgumentMismatch[];
  argumentComparisons?: EvalToolCallMatchResult["argumentComparisons"];
  /**
   * Failed calls graded as part of a later identical call; indexes are into
   * `toolsCalled`. Absent ⇒ none, which keeps a run without retries
   * byte-identical to before.
   */
  retries?: EvalToolCallRetry[];
  passed: boolean;
};

export type PromptTurnEvaluation = {
  promptIndex: number;
  prompt: string;
  expectedToolCalls: ToolCall[];
  actualToolCalls: ToolCall[];
  expectedOutput?: string;
  missing: ToolCall[];
  unexpected: ToolCall[];
  argumentMismatches: ArgumentMismatch[];
  argumentComparisons?: EvaluationResult["argumentComparisons"];
  /** As on {@link EvaluationResult}; indexes are into `actualToolCalls`. */
  retries?: EvalToolCallRetry[];
  passed: boolean;
};

export type MultiTurnEvaluationResult = EvaluationResult & {
  promptSummaries: PromptTurnEvaluation[];
  turnCount: number;
  failedTurnCount: number;
  firstFailedTurnIndex?: number;
};

/**
 * The calls as the matcher grades them: each one `toolErrors` names is marked
 * failed. Returns a way back to the caller's own call objects, because the
 * marked copies must never reach a persisted call list.
 */
function markForGrading(
  calls: ToolCall[],
  toolErrors: EvalMatchContext["toolErrors"],
): { graded: ToolCall[]; original: (call: ToolCall) => ToolCall } {
  const graded = toolErrors?.length
    ? markFailedToolCalls(calls, toolErrors)
    : calls;
  const originals = new Map(graded.map((call, index) => [call, calls[index]!]));
  return { graded, original: (call) => originals.get(call) ?? call };
}

export const evaluateResults = (
  expectedToolCalls: ToolCall[],
  toolsCalled: ToolCall[],
  isNegativeTest?: boolean,
  matchOptions?: EvalMatchOptions,
  toolErrors?: EvalMatchContext["toolErrors"],
  expectedArgumentModes?: PromptTurn["expectedArgumentModes"],
): EvaluationResult => {
  const normalizedExpected = Array.isArray(expectedToolCalls)
    ? expectedToolCalls
    : [];
  const normalizedCalled = Array.isArray(toolsCalled) ? toolsCalled : [];
  const { graded, original } = markForGrading(normalizedCalled, toolErrors);

  const result = evaluateToolCalls(
    normalizedExpected,
    graded,
    { ...matchOptions, isNegativeTest },
    expectedArgumentModes,
  );

  return {
    expectedToolCalls: normalizedExpected,
    toolsCalled: normalizedCalled,
    missing: result.missing,
    unexpected: result.extra.map(original),
    argumentMismatches: result.argumentMismatches,
    ...(result.argumentComparisons && {
      argumentComparisons: result.argumentComparisons,
    }),
    ...(result.retries.length ? { retries: result.retries } : {}),
    passed: result.passed,
  };
};

/** Re-index a turn's retries from the calls the matcher saw to every call the turn made. */
function retriesInTurn(
  retries: EvalToolCallRetry[] | undefined,
  matchable: ToolCall[],
  actual: ToolCall[],
): { retries?: EvalToolCallRetry[] } {
  if (!retries?.length) return {};
  if (matchable === actual) return { retries };
  const actualIndexOf = (index: number) => actual.indexOf(matchable[index]!);
  return {
    retries: retries.map((retry) => ({
      ...retry,
      actualIndex: actualIndexOf(retry.actualIndex),
      retriedByIndex: actualIndexOf(retry.retriedByIndex),
    })),
  };
}

export const evaluateMultiTurnResults = (
  promptTurns: PromptTurn[],
  toolsCalledByPrompt: ToolCall[][],
  isNegativeTest?: boolean,
  matchOptions?: EvalMatchOptions,
  evalContext?: EvalMatchContext,
): MultiTurnEvaluationResult => {
  const skillToolsActive = evalContext?.skillToolsActive === true;
  const mcpResourceToolNames = new Set(evalContext?.mcpResourceToolNames);
  const isExempt = (toolName: string) =>
    (skillToolsActive && isSkillToolName(toolName)) ||
    mcpResourceToolNames.has(toolName);
  const normalizedTurns = Array.isArray(promptTurns) ? promptTurns : [];
  const promptSummaries: PromptTurnEvaluation[] = normalizedTurns.map(
    (turn, promptIndex) => {
      const actualToolCalls = Array.isArray(toolsCalledByPrompt[promptIndex])
        ? toolsCalledByPrompt[promptIndex]!
        : [];

      // Pinned tool calls are fixture input, not model behavior: the call is
      // pre-determined, so it is exempt from expected/extra/order matching
      // (otherwise strict / maxExtraToolCalls=0 options would fail a legacy
      // render check). The call is still surfaced in `actualToolCalls` so it
      // flows into the transcript's toolCalls for predicate visibility.
      if (isPinnedTurn(turn)) {
        return {
          promptIndex,
          prompt: turn.prompt,
          expectedToolCalls: [],
          actualToolCalls,
          expectedOutput: turn.expectedOutput,
          missing: [],
          unexpected: [],
          argumentMismatches: [],
          passed: true,
        };
      }

      // The calls the matcher SEES. With skills or MCPJam's resource tools
      // active, their calls the turn didn't explicitly expect are dropped
      // (exempted); reported `actualToolCalls` stays unfiltered. Byte-identical
      // (same reference) when neither is active, so no behavior change there.
      const matchableToolCalls =
        skillToolsActive || mcpResourceToolNames.size > 0
          ? filterExemptCalls(actualToolCalls, turn.expectedToolCalls, isExempt)
          : actualToolCalls;

      if (isNegativeTest) {
        const evaluation = evaluateResults(
          [],
          matchableToolCalls,
          true,
          matchOptions,
        );
        return {
          promptIndex,
          prompt: turn.prompt,
          expectedToolCalls: [],
          actualToolCalls,
          expectedOutput: turn.expectedOutput,
          missing: evaluation.missing,
          unexpected: evaluation.unexpected,
          argumentMismatches: evaluation.argumentMismatches,
          passed: evaluation.passed,
        };
      }

      if (turn.expectedToolCalls.length === 0) {
        // A turn with no expectations should normally pass. The one exception
        // is bounded extras (`maxExtraToolCalls === 0`, including the legacy
        // `allowExtraToolCalls === false` shim) when the model *did* make
        // calls on this turn — those calls are unexpected extras and must
        // fail. We can't route through `evaluateResults` for the empty-actual
        // case because the SDK matcher fails positive both-empty by design.
        // A failed call retried by an identical one is part of that retry, so
        // it is not an extra here either — the same rule the matcher applies.
        const { graded, original } = markForGrading(
          matchableToolCalls,
          evalContext?.toolErrors,
        );
        const retries = findToolCallRetries(graded);
        const retried = new Set(retries.map((retry) => retry.actualIndex));
        const counted = graded.filter((_, index) => !retried.has(index));
        const turnRetries = retriesInTurn(
          retries,
          matchableToolCalls,
          actualToolCalls,
        );
        const extrasCap = resolveExtrasCap(matchOptions);
        if (extrasCap !== null && counted.length > extrasCap) {
          return {
            promptIndex,
            prompt: turn.prompt,
            expectedToolCalls: turn.expectedToolCalls,
            actualToolCalls,
            expectedOutput: turn.expectedOutput,
            missing: [],
            unexpected: counted.map(original),
            argumentMismatches: [],
            ...turnRetries,
            passed: false,
          };
        }
        return {
          promptIndex,
          prompt: turn.prompt,
          expectedToolCalls: turn.expectedToolCalls,
          actualToolCalls,
          expectedOutput: turn.expectedOutput,
          missing: [],
          unexpected: [],
          argumentMismatches: [],
          ...turnRetries,
          passed: true,
        };
      }

      const evaluation = evaluateResults(
        turn.expectedToolCalls,
        matchableToolCalls,
        undefined,
        matchOptions,
        evalContext?.toolErrors,
        turn.expectedArgumentModes,
      );
      return {
        promptIndex,
        prompt: turn.prompt,
        expectedToolCalls: turn.expectedToolCalls,
        actualToolCalls,
        expectedOutput: turn.expectedOutput,
        missing: evaluation.missing,
        unexpected: evaluation.unexpected,
        argumentMismatches: evaluation.argumentMismatches,
        ...(evaluation.argumentComparisons && {
          argumentComparisons: evaluation.argumentComparisons,
        }),
        ...retriesInTurn(
          evaluation.retries,
          matchableToolCalls,
          actualToolCalls,
        ),
        passed: evaluation.passed,
      };
    },
  );

  const assertedSummaries = isNegativeTest
    ? promptSummaries
    : promptSummaries.filter(
        // Include turns that either declared expectations OR failed at
        // evaluation time (e.g. strict-extras turn with 0 expected calls but
        // actual calls present). The latter would otherwise be silently
        // dropped from the aggregate pass/fail roll-up.
        (summary) => summary.expectedToolCalls.length > 0 || !summary.passed,
      );
  const failedSummaries = assertedSummaries.filter(
    (summary) => !summary.passed,
  );
  const firstFailedTurn = promptSummaries.find(
    (summary) => !summary.passed,
  );

  // `toolsCalled` concatenates every turn's calls, so each turn's retry
  // indexes move by the calls the turns before it made.
  let callsBefore = 0;
  const retries = promptSummaries.flatMap((summary) => {
    const offset = callsBefore;
    callsBefore += summary.actualToolCalls.length;
    return (summary.retries ?? []).map((retry) => ({
      ...retry,
      actualIndex: retry.actualIndex + offset,
      retriedByIndex: retry.retriedByIndex + offset,
    }));
  });

  return {
    expectedToolCalls: isNegativeTest
      ? []
      : assertedSummaries.flatMap((summary) => summary.expectedToolCalls),
    toolsCalled: promptSummaries.flatMap((summary) => summary.actualToolCalls),
    ...(retries.length ? { retries } : {}),
    missing: assertedSummaries.flatMap((summary) => summary.missing),
    unexpected: isNegativeTest
      ? promptSummaries.flatMap((summary) => summary.unexpected)
      : assertedSummaries.flatMap((summary) => summary.unexpected),
    argumentMismatches: assertedSummaries.flatMap(
      (summary) => summary.argumentMismatches,
    ),
    passed: failedSummaries.length === 0,
    promptSummaries,
    turnCount: promptSummaries.length,
    failedTurnCount: failedSummaries.length,
    firstFailedTurnIndex: firstFailedTurn?.promptIndex,
  };
};
