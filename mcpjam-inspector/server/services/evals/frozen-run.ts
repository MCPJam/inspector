/**
 * Frozen runs (KES-1125): a run that replays each prompt's recorded tool
 * calls instead of asking the model, so a recorded case runs the same calls
 * every time and spends no model tokens.
 *
 * A case is expanded once, before any of its iterations starts, and the
 * runner then executes it on the model-free path:
 *
 *   - Each `prompt` step becomes one `toolCall` step per recorded call, in
 *     order. The calls keep the prompt's id, so their results, renders and
 *     skips land on the step the author wrote. A prompt with no recorded
 *     calls is left out and reported as skipped.
 *   - When the run's client asks before a tool runs (`requireToolApproval`),
 *     each call's decision comes from the case's `toolApprovals` through the
 *     same ledger a live run uses: approve on an approve rule, deny on a deny
 *     rule, no rule, or a rule past its `times`. When the client doesn't ask,
 *     a live run decides nothing, and neither does a frozen one.
 *   - Checks that grade the model's reply, or that read only the agent's own
 *     calls, are reported as skipped with the reason: a frozen run has neither.
 *   - An `agent` step needs a model, and a case with nothing to replay would
 *     run nothing, so both refuse the case before it starts.
 */
import {
  createToolApprovalLedger,
  toolApprovalsSchema,
} from "@mcpjam/sdk/contract";
import {
  FINAL_MESSAGE_PREDICATE_KINDS,
  type Predicate,
} from "@mcpjam/sdk/predicates";
import type { EvalStepResultRecord } from "@/shared/eval-step-replay";
import { isWidgetAssertion, type TestStep } from "@/shared/steps";
import { AGENT_PATH_PREDICATE_KINDS } from "./pinned-call-grading";
import { InvalidModelToolApprovalsError } from "./model-tool-approvals";
import type { SkippedStep } from "./step-executor";

export const FROZEN_RUN_AGENT_STEP_REFUSAL =
  "A frozen run can't carry out agent steps. Run it live.";
export const FROZEN_RUN_NOTHING_TO_REPLAY_REFUSAL =
  "This case has no recorded tool calls for a frozen run to replay. Run it live.";
const NO_RECORDED_CALLS =
  "This prompt has no recorded tool calls, so a frozen run had nothing to replay for it.";
const NO_MODEL_REPLY = "A frozen run has no model reply to check.";
const NO_AGENT_PATH =
  "A frozen run replays the recorded calls, so it can't check which tools the model chose.";

const FINAL_MESSAGE_KINDS: ReadonlySet<string> = new Set(
  FINAL_MESSAGE_PREDICATE_KINDS,
);

/** What a frozen run changed about one case, reported on its iterations. */
export type FrozenRunPlan = {
  /** Authored steps the run left out, each with why. */
  skippedSteps: SkippedStep[];
  /** Case-level checks the run left out, each with why. */
  skippedChecks: Array<{ type: string; reason: string }>;
  /**
   * The case has prompt steps. A live run of it is model-driven, so it has no
   * default render check, and a frozen run keeps none either. A case of only
   * toolCall steps keeps the check in both.
   */
  hasPromptSteps?: boolean;
  /** Why the case can't run frozen at all. */
  refusal?: string;
};

/** A case a frozen run refused; the run records it on the case's rows. */
export class FrozenRunRefusalError extends Error {
  override name = "FrozenRunRefusalError";
}

type FreezableCase = {
  /** As the run payload carries them; checked here as the approval driver checks them. */
  toolApprovals?: unknown;
  successPredicates?: Predicate[];
  hostConfigOverride?: Record<string, unknown>;
};

/** Why a frozen run can't grade a check of this kind, if it can't. */
function skipReason(kind: string): string | undefined {
  if (FINAL_MESSAGE_KINDS.has(kind)) return NO_MODEL_REPLY;
  if (AGENT_PATH_PREDICATE_KINDS.has(kind)) return NO_AGENT_PATH;
  return undefined;
}

/**
 * `test` as a frozen run executes it. `authoredSteps` are the case's resolved
 * steps; `hostConfig` is the run's, which a case's override wins over.
 */
export function freezeEvalCase<T extends FreezableCase>(
  test: T,
  authoredSteps: readonly TestStep[],
  hostConfig?: Record<string, unknown> | null,
): T & { steps: TestStep[]; frozenRun: FrozenRunPlan } {
  const requireToolApproval =
    (test.hostConfigOverride?.requireToolApproval ??
      hostConfig?.requireToolApproval) === true;
  const rules = toolApprovalsSchema.safeParse(test.toolApprovals ?? []);
  const ledger = createToolApprovalLedger(rules.success ? rules.data : []);
  const steps: TestStep[] = [];
  const skippedSteps: SkippedStep[] = [];
  let refusal: string | undefined;

  authoredSteps.forEach((step, stepIndex) => {
    const skip = (reason: string) =>
      skippedSteps.push({ stepId: step.id, stepIndex, kind: step.kind, reason });
    if (step.kind === "agent") {
      refusal = FROZEN_RUN_AGENT_STEP_REFUSAL;
    } else if (step.kind === "prompt") {
      const calls = step.recordedToolCalls ?? [];
      if (calls.length === 0) skip(NO_RECORDED_CALLS);
      for (const call of calls) {
        // A rule is an approval the recording asked for, so its call asks on
        // any client, as a live run's does.
        const asks = requireToolApproval || (rules.success && rules.data.some((rule) =>
          rule.tool === call.toolName && (rule.server === undefined || rule.server === call.serverName)));
        const decision = asks
          ? ledger.decide({
              server: call.serverName,
              tool: call.toolName,
              arguments: call.arguments,
            })
          : undefined;
        steps.push({
          id: step.id,
          kind: "toolCall",
          serverName: call.serverName,
          toolName: call.toolName,
          arguments: call.arguments,
          ...(decision ? { approval: decision.action } : {}),
        });
      }
    } else {
      const reason =
        step.kind === "assert" && !isWidgetAssertion(step.assertion)
          ? skipReason(step.assertion.type)
          : undefined;
      if (reason) skip(reason);
      else steps.push(step);
    }
  });
  if (!refusal && !steps.some((step) => step.kind === "toolCall")) {
    refusal = FROZEN_RUN_NOTHING_TO_REPLAY_REFUSAL;
  }
  // A live run fails the case on rules that aren't valid; a frozen one refuses it.
  if (!refusal && !rules.success) refusal = new InvalidModelToolApprovalsError().message;

  const skippedChecks: FrozenRunPlan["skippedChecks"] = [];
  const successPredicates = test.successPredicates?.filter((check) => {
    const reason = skipReason(check.type);
    if (reason) skippedChecks.push({ type: check.type, reason });
    return !reason;
  });
  return {
    ...test,
    steps,
    ...(successPredicates ? { successPredicates } : {}),
    frozenRun: {
      skippedSteps,
      skippedChecks,
      hasPromptSteps: authoredSteps.some((step) => step.kind === "prompt"),
      ...(refusal ? { refusal } : {}),
    },
  };
}

/** Throws the case's frozen-run refusal, if it has one. */
export function assertFrozenRunnable(test: { frozenRun?: FrozenRunPlan }): void {
  if (test.frozenRun?.refusal) {
    throw new FrozenRunRefusalError(test.frozenRun.refusal);
  }
}

/** Step result rows for the steps a frozen run left out. */
export function frozenSkippedStepResults(test: {
  frozenRun?: FrozenRunPlan;
}): EvalStepResultRecord[] {
  return (test.frozenRun?.skippedSteps ?? []).map(
    (skipped): EvalStepResultRecord => ({ ...skipped, status: "skipped" }),
  );
}
