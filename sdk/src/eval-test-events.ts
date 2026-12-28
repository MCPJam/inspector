/**
 * The events of one `EvalTest` iteration. An admitted iteration sends
 * `iterationStart`, one `executionFinish` for each attempt the agent made,
 * then `iterationFinish` once graded, however it ends: a throw, a timeout, a
 * cancel or the capture limit. An iteration that was never admitted sends
 * `onEvent` nothing, though `onProgress` still counts it.
 */
import type { IterationStatus } from "./contract/chain.js";
import type { EvalTraceInput } from "./eval-reporting-types.js";
import type { IterationResult } from "./EvalTest.js";
import {
  messageOf,
  type EvalObserverErrors,
  type EvalRunEvents,
} from "./eval-run-events.js";
import { iterationTraceFromPrompts } from "./eval-result-mapping.js";
import type { PromptResult } from "./PromptResult.js";

export type IterationEvents = {
  /** An attempt starts; `attempt` counts from 0, as `retryCount` does. */
  attemptStarted(attempt: number): void;
  /**
   * That attempt's agent run finished. Only the first call per started
   * attempt counts, so a later failure path can't report it again.
   */
  executed(
    attempt: number,
    execution: {
      status: IterationStatus;
      prompts: readonly PromptResult[];
      error?: string;
    }
  ): void;
};

/** Runs one iteration inside its start and finish events. */
export async function trackIteration(
  scope: {
    events: EvalRunEvents;
    /** The case's own observer errors, for a failing `onProgress`. */
    errors: EvalObserverErrors;
    caseId: string;
    iterationNumber: number;
    /** Paid for, or run under a suite's admission. */
    admitted: boolean;
    progress: { completed: number; total: number };
  },
  run: (iteration: IterationEvents) => Promise<IterationResult>
): Promise<IterationResult> {
  const { events, errors, caseId, iterationNumber, admitted } = scope;
  /** When each started attempt began, until its `executionFinish`. */
  const running = new Map<number, number>();
  const iteration: IterationEvents = {
    attemptStarted(attempt) {
      if (admitted) running.set(attempt, Date.now());
    },
    executed(attempt, execution) {
      const startedAt = running.get(attempt);
      if (startedAt === undefined) return;
      running.delete(attempt);
      events.emit(
        {
          type: "executionFinish",
          caseId,
          iterationNumber,
          status: execution.status,
          attempt: attempt + 1,
          durationMs: Date.now() - startedAt,
          tokens: tokensOf(execution.prompts),
          ...(events.publishes ? traceOf(events, execution.prompts) : {}),
          ...(execution.error ? { error: execution.error } : {}),
        },
        errors
      );
    },
  };
  if (admitted)
    events.emit({ type: "iterationStart", caseId, iterationNumber }, errors);
  let result: IterationResult | undefined;
  let thrown: { error: unknown } | undefined;
  try {
    result = await run(iteration);
    return result;
  } catch (error) {
    thrown = { error };
    throw error;
  } finally {
    const completed = ++scope.progress.completed;
    const { total } = scope.progress;
    if (!admitted) {
      events.emit(
        { type: "iterationNotStarted", caseId, completed, total },
        errors
      );
    } else {
      const status = result?.status ?? "failed";
      const error =
        result?.error ?? (thrown ? messageOf(thrown.error) : undefined);
      // An attempt ended by the capture limit, or by a throw no other path
      // reported: no trace, which the limit says not to keep.
      for (const attempt of [...running.keys()])
        iteration.executed(attempt, { status, prompts: [], error });
      events.emit(
        {
          type: "iterationFinish",
          caseId,
          iterationNumber,
          status,
          passed: result?.passed === true && status !== "cancelled",
          evaluatorResults: result?.evaluatorResults ?? [],
          ...(error ? { error } : {}),
          completed,
          total,
        },
        errors
      );
    }
  }
}

function tokensOf(prompts: readonly PromptResult[]) {
  const tokens = { input: 0, output: 0, total: 0 };
  for (const prompt of prompts) {
    tokens.input += prompt.inputTokens();
    tokens.output += prompt.outputTokens();
    tokens.total += prompt.totalTokens();
  }
  return tokens;
}

/** The trace `onEvent` receives: the shape the SDK uploads. */
function traceOf(
  events: EvalRunEvents,
  prompts: readonly PromptResult[]
): { trace?: EvalTraceInput } {
  try {
    const messages = prompts.flatMap((prompt) =>
      prompt
        .getMessages()
        .map((message) => ({ role: message.role, content: message.content }))
    );
    const trace = iterationTraceFromPrompts([...prompts], messages);
    return trace ? { trace } : {};
  } catch (error) {
    events.warn(
      `An attempt's trace could not be read, so onEvent received it without one: ${messageOf(error)}`
    );
    return {};
  }
}
