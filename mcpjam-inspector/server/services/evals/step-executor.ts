import type { TimeoutMetadata } from "../../utils/run-supervisor/deadline.js";
import type { InfraFailureEvidence } from "../../utils/infra-failure-evidence.js";
/**
 * step-executor.ts — the single sequential executor over a unified `TestStep[]`.
 *
 * Replaces the old model-vs-pinned per-turn binary (`runIterationWithAiSdk`'s
 * `for promptIndex … isPinnedTurn` loop and its three siblings) with ONE
 * in-order executor. Each step reads/mutates an explicit {@link
 * StepExecutionState}; an `assert` step evaluates against a point-in-time
 * snapshot of that state at its exact position (strictly more expressive than
 * the old turn-scoped checks).
 *
 * Engine boundary: the two model/tool engines (`runDirectChatTurn` /
 * `runPinnedTurn`, plus the hosted backend driver) differ in wiring per runner
 * variant, so the executor does NOT own them — it accepts `onPrompt` /
 * `onToolCall` handlers that the caller supplies (the "three terminals" — SSE,
 * recorder, grader — attach as adapters over those handlers' own callbacks).
 * The executor OWNS `interact` and `assert`, which only touch the shared
 * browser session context + the `@mcpjam/sdk` predicate engine, so those live
 * in exactly one place across all four runner paths.
 *
 * Transcript boundary (Phase 2): only `prompt` / `toolCall` steps append to
 * `state.messages` (→ chatSessions transcript). `interact` / `assert` land on
 * `testIteration` via `assertionResults` / browser-interaction records — they
 * MUST NOT leak into the chatSessions writer.
 */

import { requiresToolReceipt, webLedgerIncomplete } from "@/shared/eval-tool-call-projection";
import type { ModelMessage } from "ai";
import { sanitizePredicate } from "@mcpjam/sdk/predicates";
import type {
  TranscriptToolDeclaration,
  TranscriptToolInventoryEntry,
  TranscriptViewContext,
} from "@mcpjam/sdk/predicates";
import type { PredicateResult, ToolErrorRecord } from "@/shared/eval-matching";
import {
  buildIterationTranscript,
  checkRole,
  extractFinalAssistantMessage,
  summarizeRenderObservations,
  widgetCallToToolCall,
} from "@/shared/eval-matching";
import type { ToolCall } from "@/shared/eval-matching";
import type {
  EvalTraceSpan,
  RunnerWidgetRenderObservation,
} from "@/shared/eval-trace";
import type { EvalStepStatus } from "@/shared/eval-stream-events";
import {
  isAgentStep,
  isAssertStep,
  isInteractStep,
  isPromptStep,
  isToolCallStep,
  isWidgetAssertion,
  stepTurnIndices,
  type AssertStep,
  type InteractStep,
  type PromptStep,
  type TestStep,
  type ToolCallStep,
} from "@/shared/steps";
import type { BrowserSessionContext, WidgetStepOutcome } from "../browser-session-context";
import { consumeWidgetFollowUps } from "../widget-followup-consumer.js";
import {
  assertionScope,
  evaluateWithPinnedResults,
  recordPinnedCall,
  type AssertionScope,
  type PinnedCallRecord,
} from "./pinned-call-grading";
import type { PinnedCallEvidence } from "./pinned-turn";
import {
  annotateToolCallsWithInventoryKeys,
  extractTranscriptEvidence,
  withPinnedDeclarationInventory,
} from "./transcript-evidence";
import type { AccountRouting } from "./account-routing";
import { logger } from "../../utils/logger.js";
import { runAgentStep, type AgentStepBrowser } from "./agent-step/driver";
import type { AgentStepModel } from "./agent-step/model";
import type { AgentStepSecrets } from "./agent-step/secrets";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import { resolveCaseSecrets, withTypedSecrets } from "./case-secrets";
import { scrubCaseSecrets, withReplySecrets } from "./input-answers.js";
import type { ClientDecisionLog } from "./client-decisions.js";

/** Accumulated token usage in AI-SDK-canonical shape. */
export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/**
 * One verdict-bearing record per `assert` step, keyed by the step's id +
 * position. Replaces the old per-turn `metadata.predicates`. A
 * `PredicateResult` for a transcript predicate; a synthesized result for a
 * DOM-level `WidgetAssertion` (no SDK `Predicate` exists for those).
 */
export interface StepAssertionResult {
  stepId: string;
  stepIndex: number;
  passed: boolean;
  reason: string;
  /** The transcript-predicate verdict, when the assert was a `Predicate`. */
  predicateResult?: PredicateResult;
}

/** A fail-closed `interact` outcome (widget not mounted / wrong tool). */
export interface InteractionFailure {
  stepId: string;
  stepIndex: number;
  toolName: string;
  reason: string;
}

/**
 * The explicit execution state threaded through every step. An `assert`
 * snapshots this at its exact position.
 */
export interface StepExecutionState {
  /** Transcript messages — ONLY `prompt`/`toolCall` steps append here. */
  messages: ModelMessage[];
  /** Every observed/executed tool call across the run, in order. */
  toolCalls: ToolCall[];
  /**
   * The SAME tool calls bucketed by TURN ordinal (`stepTurnIndices`), so the
   * verdict adapter feeds `evaluateMultiTurnResults(promptTurns, toolCallsByTurn)`
   * with zero reconstruction. A `prompt`/`toolCall` step's calls land in its own
   * turn; an `interact` step's widget→host calls land in the current (last-opened)
   * turn — identical to the legacy runner's `promptIndex` bucketing + the
   * `widgetToolCallsByPromptIndex` merge. Bucket contract: see the plan.
   */
  toolCallsByTurn: ToolCall[][];
  /** Tool failures observed outside any trace (pinned calls, etc.). */
  toolErrors: ToolErrorRecord[];
  /**
   * Each `toolCall` step that ran, with its call's own result, which
   * `messages` leaves out: what a result assertion about it grades, and which
   * calls are not the agent's (see `pinned-call-grading.ts`).
   */
  pinnedCalls: PinnedCallRecord[];
  reviewedToolChecks?: boolean;
  /**
   * Trace spans the engine recorded for the steps run so far. With `messages`
   * they are the evidence result and timing checks read — the same two
   * channels the case-level verdict extracts from the finished trace.
   */
  spans: EvalTraceSpan[];
  /** Render observations the browser session collected (live reference). */
  widgetRenderObservations: readonly RunnerWidgetRenderObservation[];
  /** What App views added to model requests so far (live reference). */
  viewContext?: readonly TranscriptViewContext[];
  /** One entry per `assert` step. */
  assertionResults: StepAssertionResult[];
  /** Fail-closed interaction failures (any ⇒ iteration fails). */
  interactionFailures: InteractionFailure[];
  /**
   * Steps that never ran because fail-fast halted execution at an earlier failed
   * `assert`/`interact`. Persisted (PR6) so a non-live suite result explains why
   * later checks are absent; surfaced as "Skipped" in the step UI.
   */
  skippedSteps: SkippedStep[];
  /**
   * The step whose engine call, follow-up turn or saved approval failed and
   * halted the run.
   * Kept on the step, not only as the iteration error, so the persisted step
   * rows show which step failed and why instead of an `ok` row followed by
   * skipped ones.
   */
  failedStep?: FailedEngineStep;
  /** Accumulated usage across `prompt` steps. */
  usage: UsageSummary;
  /**
   * What the selected servers declared, so an `assert` step's checks that
   * read declarations (such as declared output schemas) see the same
   * inventory the case-level verdict does.
   */
  toolDeclarations?: TranscriptToolDeclaration[];
  declarationsCaptured?: "complete" | "partial" | "absent";
  getToolInventory?: () => TranscriptToolInventoryEntry[] | undefined;
  accountRouting?: AccountRouting;
  connectionKeys?: ReadonlyMap<string, string>;
  /** The decisions channel so far (live); absent where the runner can't see it. */
  clientDecisionLog?: ClientDecisionLog;
}

/** A step whose engine call, follow-up turn or saved approval failed and halted the run. */
export interface FailedEngineStep {
  stepId: string;
  stepIndex: number;
  error: string;
  source?: "model" | "setup";
  code?: string;
}

/** A step that fail-fast skipped (an earlier step failed). */
export interface SkippedStep {
  stepId: string;
  stepIndex: number;
  kind: TestStep["kind"];
  /** The failing step that triggered the halt. */
  reason: string;
}

type DeclarationField =
  | "toolDeclarations"
  | "declarationsCaptured"
  | "getToolInventory"
  | "accountRouting"
  | "connectionKeys";
export function createStepExecutionState(
  declarations: Pick<StepExecutionState, DeclarationField> = {},
): StepExecutionState {
  return {
    ...declarations,
    messages: [],
    toolCalls: [],
    toolCallsByTurn: [],
    toolErrors: [],
    pinnedCalls: [],
    spans: [],
    widgetRenderObservations: [],
    assertionResults: [],
    interactionFailures: [],
    skippedSteps: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  };
}

/** Outcome the caller's engine handlers return for a `prompt`/`toolCall` step. */
export interface StepEngineOutcome {
  /** Transcript messages produced by this step (appended to `state.messages`). */
  messages?: ModelMessage[];
  /** Tool calls observed/executed during this step. */
  toolCalls?: ToolCall[];
  /** Tool failures observed during this step (folded into the transcript). */
  toolErrors?: ToolErrorRecord[];
  /** A `toolCall` step's own result: its `messages` are text-only. */
  pinnedCall?: PinnedCallEvidence;
  /** Trace spans recorded during this step (tool timings for step checks). */
  spans?: EvalTraceSpan[];
  /** Usage delta for this step (`prompt` only; `toolCall` issues none). */
  usage?: Partial<UsageSummary>;
  /**
   * A fatal, iteration-level error (e.g. stream returned nothing, pinned
   * server not connected). Stops the executor; the caller's verdict gate reads
   * it via the returned `iterationError`.
   */
  timeout?: TimeoutMetadata;
  iterationError?: string;
  iterationErrorDetails?: string;
  /**
   * This step's engine reported that the turn was CANCELLED — aborted from
   * outside rather than finished, well or badly.
   *
   * Carried across the bridge because it is not an error and not a result:
   * without it a cancelled turn arrives as an empty delta, indistinguishable
   * from a turn that simply produced nothing, and the executor marches on to
   * the next step of a run somebody already stopped. Cancellation used to
   * survive only because the iteration runner separately re-read the run's
   * abort signal — true in production, but a second source of truth for a
   * fact this outcome already knows.
   */
  cancelled?: boolean;
  /**
   * WHICH LAYER produced `iterationError`, reported by the catch site that
   * raised it rather than inferred from its text.
   *
   * `model` is the model-call layer — our provider, not the MCP server under
   * test. The chain uses it to stop filing an outage or an exhausted credit
   * balance as an unattributed server failure. Absent when the caller does
   * not know, which reads as "unclassified" and changes nothing.
   */
  errorSource?: "model" | "setup";
  /** The engine's structured code, when the failure carried one. */
  errorCode?: string;
  /** HTTP status, when the failure came from a non-OK response. */
  errorHttpStatus?: number;
  /**
   * The producer's STRUCTURED evidence that one of OUR layers failed. Read
   * only by the eval infra-error classifier (`infra-error-classification.ts`);
   * absent ⇒ unclassified.
   */
  errorInfra?: InfraFailureEvidence;
  /**
   * When true, the iterationError is a SETUP failure (status:"failed"), not an
   * assertion failure (status:"completed"+error). Mirrors the pinned
   * not-connected behavior.
   */
  setupFailure?: boolean;
}

export interface StepExecutorHandlers {
  /**
   * Drive one model-driven `prompt` step through the shared engine
   * (`runDirectChatTurn` / hosted backend driver). `stepIndex` is the position
   * in the full `TestStep[]`; `turnOrdinal` is the TURN index from
   * `stepTurnIndices` (advances on `prompt` AND `toolCall`) — the unified
   * ordinal that also stamps `setActivePromptIndex` and the tool-call buckets,
   * so trace/SSE `promptIndex`, browser artifacts, and the matcher feed all
   * agree. (Equals the legacy `promptIndex` when no pinned `toolCall` steps are
   * interleaved.)
   */
  onPrompt(args: {
    step: PromptStep;
    stepIndex: number;
    turnOrdinal: number;
  }): Promise<StepEngineOutcome>;
  /**
   * Execute one deterministic `toolCall` step (`runPinnedTurn` + render). Same
   * `turnOrdinal` scheme as `onPrompt` for stamping the synthetic toolCallId.
   */
  onToolCall(args: {
    step: ToolCallStep;
    stepIndex: number;
    turnOrdinal: number;
  }): Promise<StepEngineOutcome>;
  /**
   * Drive ONE model continuation turn seeded by a widget `ui/message` follow-up
   * captured during an `interact` step (the run-side analogue of Playground's
   * `useChat` auto-continue). Shares the interact's `turnOrdinal` so the
   * resulting tool calls bucket into that turn — exactly where a turn-scoped
   * `toolCalledWith` assert reads them. Optional: only the production handlers
   * implement it; the executor no-ops when it's absent.
   */
  onFollowUp?(args: {
    text: string;
    stepIndex: number;
    turnOrdinal: number;
  }): Promise<StepEngineOutcome>;
  /** An `agent` step's model, on the path prompt steps use. Absent ⇒ the
   *  iteration has no model, and an agent step fails saying so. */
  onAgentModel?: AgentStepModel;
}

export interface StepExecutorResult {
  state: StepExecutionState;
  /** Set when a `prompt`/`toolCall` step reported a fatal error. */
  timeout?: TimeoutMetadata;
  iterationError?: string;
  iterationErrorDetails?: string;
  /** Which layer raised `iterationError` — see `StepEngineOutcome`. */
  errorSource?: "model" | "setup";
  errorCode?: string;
  errorHttpStatus?: number;
  errorInfra?: InfraFailureEvidence;
  /** A step's engine reported cancellation — see `StepEngineOutcome`. */
  cancelled?: boolean;
  /** True when `iterationError` is a setup (not assertion) failure. */
  setupFailure: boolean;
}

/** True when the case has any `interact`/`agent`/widget-`assert` step needing a live widget. */
export function hasWidgetDrivingStep(steps: TestStep[]): boolean {
  return steps.some(
    (s) =>
      isInteractStep(s) || isAgentStep(s) || (isAssertStep(s) && isWidgetAssertion(s.assertion)),
  );
}

/**
 * Record tool calls in BOTH the flat in-order list (point-in-time predicate
 * snapshots) and the per-turn bucket (matcher feed). `turn` is the
 * `stepTurnIndices` ordinal of the step that produced them.
 */
function recordToolCalls(
  state: StepExecutionState,
  turn: number,
  calls: ToolCall[],
): void {
  if (calls.length === 0) return;
  state.toolCalls.push(...calls);
  (state.toolCallsByTurn[turn] ??= []).push(...calls);
}

function applyOutcome(
  state: StepExecutionState,
  outcome: StepEngineOutcome,
  turn: number,
): void {
  if (outcome.messages?.length) state.messages.push(...outcome.messages);
  if (outcome.toolCalls?.length)
    recordToolCalls(state, turn, outcome.toolCalls);
  if (outcome.toolErrors?.length) state.toolErrors.push(...outcome.toolErrors);
  if (outcome.spans?.length) state.spans.push(...outcome.spans);
  if (outcome.usage) {
    state.usage.inputTokens += outcome.usage.inputTokens ?? 0;
    state.usage.outputTokens += outcome.usage.outputTokens ?? 0;
    state.usage.totalTokens += outcome.usage.totalTokens ?? 0;
  }
}

/**
 * Snapshot the state as an `IterationTranscript` for point-in-time predicate
 * eval. `scope` replaces the channels one assertion reads differently.
 */
function snapshotTranscript(
  state: StepExecutionState,
  scope: AssertionScope = {},
) {
  const finalAssistantMessage = extractFinalAssistantMessage(state.messages);
  // Tool results and per-call timings, read from the messages and spans the
  // steps so far produced — exactly how the case-level verdict reads them from
  // the finished trace (`iteration-verdict.ts`). Without these, every result or
  // timing check scored at an assert step reported "no tool results captured".
  const evidence = extractTranscriptEvidence(
    { messages: state.messages, spans: state.spans },
    state.accountRouting,
    state.connectionKeys,
  );
  const toolInventory = withPinnedDeclarationInventory(
    state.getToolInventory?.(),
    state.toolDeclarations,
    state.pinnedCalls,
  );
  const toolCalls = annotateToolCallsWithInventoryKeys(
    state.toolCalls,
    { messages: state.messages },
    state.accountRouting,
    state.pinnedCalls,
    toolInventory,
  );
  const transcript = buildIterationTranscript({
    toolCalls,
    toolResults: evidence.toolResults,
    resultsCaptured: evidence.resultsCaptured,
    toolCallTimings: evidence.toolCallTimings,
    timingsCaptured: evidence.timingsCaptured,
    toolDeclarations: state.toolDeclarations,
    declarationsCaptured: state.declarationsCaptured,
    ...(toolInventory !== undefined ? { toolInventory } : {}),
    ...(finalAssistantMessage !== undefined ? { finalAssistantMessage } : {}),
    usage:
      state.usage.inputTokens ||
      state.usage.outputTokens ||
      state.usage.totalTokens
        ? state.usage
        : undefined,
    renderObservations: summarizeRenderObservations(
      state.widgetRenderObservations,
    ),
    toolErrors: state.toolErrors,
    // Counted here rather than passed as a `trace`: a trace would also feed
    // its tool errors in, double-counting `state.toolErrors`.
    turnCount: state.messages.filter((m) => m.role === "user").length,
    ...scope,
  });
  return {
    ...transcript,
    ...(state.clientDecisionLog ? { clientDecisions: [...state.clientDecisionLog.decisions] } : {}),
    // None recorded reads as absent, so `viewContextSent` says none was.
    ...(state.viewContext?.length ? { viewContext: [...state.viewContext] } : {}),
  };
}

async function runInteractStep(
  step: InteractStep,
  stepIndex: number,
  turn: number,
  browser: Pick<BrowserSessionContext, "replayInteractStep">,
  state: StepExecutionState,
  secretValues: ReadonlyMap<string, string>,
): Promise<WidgetStepOutcome> {
  // A typed secret goes into the field; its record shows the placeholder.
  const typed = withTypedSecrets(step.action, secretValues);
  const outcome = typed
    ? await browser.replayInteractStep(step.toolName, typed.action, typed.shownText)
    : await browser.replayInteractStep(step.toolName, step.action);
  // Fold any widget→host tool calls this action triggered into the transcript
  // timeline, in order, so a later `toolCalledWith` assert sees widget-initiated
  // calls exactly like model-initiated ones (point-in-time eval against
  // `state.toolCalls`). They also bucket into the interact's CURRENT turn, so the
  // matcher sees them as actuals for that turn (mirrors `widgetToolCallsByPromptIndex`).
  if (outcome.widgetToolCalls?.length) {
    recordToolCalls(
      state,
      turn,
      outcome.widgetToolCalls.map(widgetCallToToolCall),
    );
  }
  // Fail closed: a not-mounted / ambiguous (wrong-tool) widget fails the
  // iteration. A successful action that the harness reports failed (e.g. the
  // locator didn't resolve) is ALSO a fail-closed interaction failure — the
  // recorded scenario could not be reproduced. A step that can't run on this
  // page at all (`code`) is the run's failure instead (`notRun`).
  if (!outcome.ok && !outcome.code) {
    state.interactionFailures.push({
      stepId: step.id,
      stepIndex,
      toolName: step.toolName,
      reason: outcome.reason ?? `interact "${step.action.kind}" failed`,
    });
  }
  return outcome;
}

/**
 * After a SUCCESSFUL `prompt` / `toolCall` / `interact` step, drain any widget
 * `ui/message` follow-ups and replay each as a model continuation turn (the
 * headless analogue of Playground's `useChat` auto-continue). R3 consolidation:
 * this is the SINGLE follow-up loop for both local and hosted (the hosted
 * per-turn recursion was deleted), called after every authored step so a widget
 * that emits a message during a prompt turn (auto-send on render) is driven the
 * same as one from an interact click.
 *
 * Bounded to three assistant follow-up turns per drain invocation (the budget
 * resets at the existing step and agent-action boundaries). Each turn's outcome is folded into the *spawning* step's
 * `turn` via {@link applyOutcome}, so its tool calls land in
 * `state.toolCallsByTurn[turn]` — where a turn-scoped `toolCalledWith` assert
 * reads them. Returns an iteration error string on the first failed follow-up
 * turn, else `undefined`. No-op when the handler doesn't implement `onFollowUp`;
 * for the common eval (no widget `ui/message`) `drainFollowUps()` returns `[]`
 * and this is a no-op beyond one log line.
 *
 * MUST be called only after the step's own fail-fast guard passed — never drain
 * from a half-applied/failed step.
 */
async function drainAndDriveFollowUps(
  stepLabel: string,
  stepIndex: number,
  turn: number,
  browser: Pick<BrowserSessionContext, "drainFollowUps">,
  handlers: StepExecutorHandlers,
  state: StepExecutionState,
  isAborted?: () => boolean,
  abortSignal?: AbortSignal,
  // The failing OUTCOME, not just its message. Reducing it to a string here
  // discarded the layer attribution, so a provider failure on a widget
  // follow-up turn stayed uncategorised even once the hosted bridge carried it.
): Promise<StepEngineOutcome | undefined> {
  if (!handlers.onFollowUp) return undefined;
  const result = await consumeWidgetFollowUps({
    drainFollowUps: (signal) => browser.drainFollowUps(signal),
    signal: abortSignal,
    isAborted,
    onDrained: (count) => {
      logger.info(
        `[evals] ${stepLabel} (step ${stepIndex}) drained ${count} widget ui/message follow-up(s)`,
      );
    },
    onBudgetExhausted: () => {
      logger.warn(
        `[evals] widget follow-up budget exhausted at step ${stepIndex}; dropping further ui/message follow-ups`,
      );
    },
    onFollowUp: async (text) => {
      const outcome = await handlers.onFollowUp!({
        text,
        stepIndex,
        turnOrdinal: turn,
      });
      applyOutcome(state, outcome, turn);
      return outcome;
    },
    shouldStop: (outcome) => outcome.cancelled === true || !!outcome.iterationError,
  });
  if (result.status === "terminal") return result.outcome;
  if (result.status === "cancelled") return { cancelled: true };
  return undefined;
}

async function runAssertStep(
  step: AssertStep,
  stepIndex: number,
  browser: Pick<BrowserSessionContext, "evaluateWidgetAssertion">,
  state: StepExecutionState,
): Promise<string | undefined> {
  if (isWidgetAssertion(step.assertion)) {
    // DOM-level assertion: evaluate against the live widget. Fails closed when
    // the targeted widget isn't mounted. Returns why it can't run on this page at all.
    const outcome = await browser.evaluateWidgetAssertion(
      step.assertion.toolName,
      step.assertion,
    );
    if (outcome.code) return outcome.reason ?? outcome.code;
    state.assertionResults.push({
      stepId: step.id,
      stepIndex,
      passed: outcome.ok,
      reason: outcome.ok
        ? `widget assertion "${step.assertion.kind}" passed`
        : outcome.reason ?? `widget assertion "${step.assertion.kind}" failed`,
    });
    return;
  }
  const scope = assertionScope(state, step.assertion);
  if (
    scope.resultsCaptured === undefined &&
    requiresToolReceipt(step.assertion.type) &&
    webLedgerIncomplete(state.messages)
  ) {
    const reason = "The turn's tool call record is incomplete.";
    // A check that never ran stores the predicate an evaluated one does: with
    // its argument values redacted, or the two hash to different scorers and
    // a sensitive value reaches the persisted row.
    state.assertionResults.push({
      stepId: step.id,
      stepIndex,
      passed: false,
      reason,
      predicateResult: scrubCaseSecrets<PredicateResult>({
        predicate: sanitizePredicate(step.assertion),
        passed: false,
        status: "error",
        reason,
      }),
    });
    return;
  }
  // Transcript-level predicate: evaluate against the state snapshot at this
  // exact position (point-in-time).
  // A pinned call is graded as returned; its reason, which can quote it, keeps the placeholder.
  const [result] = scrubCaseSecrets(evaluateWithPinnedResults(
    snapshotTranscript(state, scope),
    [step.assertion],
    state.pinnedCalls,
  ));
  state.assertionResults.push({
    stepId: step.id,
    stepIndex,
    passed: result?.passed ?? false,
    reason: result?.reason ?? "predicate evaluation produced no result",
    ...(result ? { predicateResult: result } : {}),
  });
}

function recordFailedStep(
  state: StepExecutionState,
  step: TestStep,
  stepIndex: number,
  error: string,
  outcome: Pick<StepEngineOutcome, "errorSource" | "errorCode"> = {},
): void {
  state.failedStep = {
    stepId: step.id,
    stepIndex,
    error,
    ...(outcome.errorSource ? { source: outcome.errorSource } : {}),
    ...(outcome.errorCode ? { code: outcome.errorCode } : {}),
  };
}

/** Record `steps[fromIndex…]` as fail-fast-skipped (an earlier step failed). */
function recordSkippedSteps(
  state: StepExecutionState,
  steps: TestStep[],
  fromIndex: number,
  reason: string,
): void {
  for (let i = fromIndex; i < steps.length; i++) {
    const s = steps[i]!;
    state.skippedSteps.push({
      stepId: s.id,
      stepIndex: i,
      kind: s.kind,
      reason,
    });
  }
}

/**
 * Execute a `TestStep[]` sequentially against `state`, dispatching engine
 * (`prompt`/`toolCall`) steps to the caller's handlers and owning
 * `interact`/`assert`. Stops on the first fatal engine error OR the first failed
 * `assert`/`interact` (fail-fast) — remaining steps are recorded as Skipped. The
 * verdict stays correct: a halted run can't have passed the steps it never ran.
 */
export async function executeSteps(args: ExecuteStepsArgs): Promise<StepExecutorResult> {
  if (args.setupFailure) return notRun(args, args.setupFailure);
  const secrets = await resolveCaseSecrets({
    steps: args.steps,
    ...(args.inputAnswers && { inputAnswers: args.inputAnswers }),
    ...(args.projectSecrets && { secrets: args.projectSecrets }),
    ...(args.repliesAnsweredElsewhere && { repliesAnsweredElsewhere: true }),
  });
  if ("failure" in secrets) return notRun(args, secrets.failure);
  if (!secrets.values.size) return runSteps(args, secrets.values);
  // A saved reply sends its value whenever its question comes, and the app can show it.
  const sent = args.inputAnswers?.some((answer) => JSON.stringify(answer.content ?? {}).includes("{{secret:"));
  args.browser.protectSecrets([...secrets.values].map(([name, value]) => ({ name, value })), sent);
  return withReplySecrets(secrets.values, () => runSteps(args, secrets.values));
}

/** A case that can't start, or a step that can't run on its page: from `from` on no step runs, and the iteration is a setup failure. */
function notRun(args: ExecuteStepsArgs, reason: string, from = 0): StepExecutorResult {
  recordSkippedSteps(args.state, args.steps, from, reason);
  const turns = stepTurnIndices(args.steps);
  args.steps.forEach((step, stepIndex) =>
    stepIndex >= from && args.onStepStatus?.({ stepId: step.id, stepIndex, kind: step.kind, turnOrdinal: turns[stepIndex]!, status: "skipped" }));
  return { state: args.state, iterationError: reason, errorSource: "setup", setupFailure: true };
}

export type ExecuteStepsArgs = {
  setupFailure?: string;
  steps: TestStep[];
  state: StepExecutionState;
  browser: Pick<
    BrowserSessionContext,
    | "replayInteractStep"
    | "evaluateWidgetAssertion"
    | "setKeepWidgetsMountedForSteps"
    | "setActivePromptIndex"
    | "setActiveAuthoredStepId"
    | "widgetRenderObservations"
    | "drainFollowUps"
    | keyof AgentStepBrowser
  > & Partial<Pick<BrowserSessionContext, "viewContext">>;
  handlers: StepExecutorHandlers;
  /** The project secrets the case's steps and replies name. Absent ⇒ this run can't read them. */
  projectSecrets?: AgentStepSecrets;
  /** The case's saved replies, checked for secrets before any step runs. */
  inputAnswers?: readonly InputAnswer[];
  /** A harness answers the case's questions through its own connection, which can't read project secrets. */
  repliesAnsweredElsewhere?: boolean;
  /** Records a span the executor made rather than a turn handler: a client
   *  decision, an agent step's action, or a note on an action's app tool calls. */
  onClientDecision?: (span: EvalTraceSpan) => void;
  onScriptedApproval?: (step: ToolCallStep, approved: boolean) => Promise<void>;
  resolveDeniedToolServer?: (step: Extract<TestStep, { kind: "toolCall" }>) => string | undefined;
  /** Aborted check — when true at a step boundary the executor stops early. */
  isAborted?: () => boolean;
  abortSignal?: AbortSignal;
  /**
   * Per-step status hook (PR5): fires `running` when a step starts, then
   * `ok`/`fail` on completion, and `skipped` for every step fail-fast never ran.
   * The streaming runner forwards these as `step_status` SSE events keyed by
   * `stepId` so the editor ticks individual cards.
   */
  onStepStatus?: (event: {
    stepId: string;
    stepIndex: number;
    kind: TestStep["kind"];
    turnOrdinal: number;
    status: EvalStepStatus;
  }) => void;
};

async function runSteps(
  args: ExecuteStepsArgs,
  secretValues: ReadonlyMap<string, string>,
): Promise<StepExecutorResult> {
  const { steps, state, browser, handlers, isAborted, abortSignal, onStepStatus } = args;
  const startedAt = Date.now();

  // Bind the state's render-observation field to the browser session's live
  // array (a stable reference the session pushes into as widgets render). This
  // is what makes a `widgetRendered` transcript assert see the renders that
  // already happened — `snapshotTranscript` reads `state.widgetRenderObservations`
  // point-in-time, and createStepExecutionState() seeds it with an empty array.
  state.widgetRenderObservations = browser.widgetRenderObservations;
  if (browser.viewContext) state.viewContext = browser.viewContext;

  // Keep rendered widgets mounted when a later interact/assert needs to drive
  // them. Set once up front so the render hooks honor it from the first render.
  if (hasWidgetDrivingStep(steps)) {
    browser.setKeepWidgetsMountedForSteps(true);
  }

  // Canonical turn ordinal per step (the bucket contract): a `prompt`/`toolCall`
  // opens a turn; `interact`/`assert` fold into the current turn. One ordinal
  // drives `setActivePromptIndex` stamping, the handler `turnOrdinal`, and the
  // `toolCallsByTurn` bucket — so artifacts, trace `promptIndex`, and the matcher
  // feed never diverge (the former split prompt/call counters could, on a pinned
  // `toolCall` interleaved with prompts).
  const turnByStep = stepTurnIndices(steps);

  const emitStatus = (idx: number, status: EvalStepStatus) => {
    if (!onStepStatus) return;
    const s = steps[idx]!;
    onStepStatus({
      stepId: s.id,
      stepIndex: idx,
      kind: s.kind,
      turnOrdinal: turnByStep[idx]!,
      status,
    });
  };
  const emitSkipped = (fromIndex: number) => {
    for (let i = fromIndex; i < steps.length; i++) emitStatus(i, "skipped");
  };

  // R3: after a SUCCESSFUL step, drain + drive any widget `ui/message` follow-ups
  // into the step's turn. Returns a fail-fast `StepExecutorResult` when a
  // follow-up turn errored (caller returns it), else `undefined` (caller goes on).
  const runFollowUps = async (
    label: string,
    sIdx: number,
    turn: number,
  ): Promise<StepExecutorResult | undefined> => {
    const failed = await drainAndDriveFollowUps(
      label,
      sIdx,
      turn,
      browser,
      handlers,
      state,
      isAborted,
      abortSignal,
    );
    if (!failed) return undefined;
    emitStatus(sIdx, "fail");
    if (!failed.cancelled && failed.iterationError) {
      recordFailedStep(state, steps[sIdx]!, sIdx, failed.iterationError, failed);
    }
    recordSkippedSteps(
      state,
      steps,
      sIdx + 1,
      // A cancelled follow-up has NO error, so the errored wording would
      // interpolate `undefined` into the reason every skipped step carries.
      failed.cancelled
        ? `widget follow-up turn cancelled (step ${sIdx})`
        : `widget follow-up turn errored (step ${sIdx}): ${failed.iterationError}`,
    );
    emitSkipped(sIdx + 1);
    // The SAME shape the prompt-step failure path returns. A follow-up turn
    // dying on the provider is the same event as a prompt turn dying on it, and
    // reporting one and not the other made the attribution depend on which
    // turn the model happened to fail.
    return {
      state,
      // Carried across THIS boundary too. Making `drainAndDriveFollowUps`
      // return on a cancelled outcome only moved the drop one frame up: a
      // cancellation has no `iterationError`, so a result built solely from
      // that field told the callers nothing, and execution continued past a
      // follow-up the engine had already stopped. The runners recovered only
      // when their separate abort signal happened to be set — which is the
      // second-source-of-truth fragility this change set out to remove.
      ...(failed.cancelled ? { cancelled: true } : {}),
      ...(failed.timeout ? { timeout: failed.timeout } : {}),
      iterationError: failed.iterationError,
      ...(failed.iterationErrorDetails
        ? { iterationErrorDetails: failed.iterationErrorDetails }
        : {}),
      ...(failed.errorSource ? { errorSource: failed.errorSource } : {}),
      ...(failed.errorCode ? { errorCode: failed.errorCode } : {}),
      ...(typeof failed.errorHttpStatus === "number"
        ? { errorHttpStatus: failed.errorHttpStatus }
        : {}),
      ...(failed.errorInfra ? { errorInfra: failed.errorInfra } : {}),
      setupFailure: false,
    };
  };

  for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
    if (isAborted?.()) break;
    const step = steps[stepIndex]!;
    const turnOrdinal = turnByStep[stepIndex]!;
    // Stamp every artifact this step produces (renders, interaction rows) with
    // the authored step id so the replay Steps view buckets by authored step.
    // Set for ALL kinds (incl. interact/assert, which don't advance promptIndex).
    browser.setActiveAuthoredStepId(step.id);

    if (isPromptStep(step)) {
      // Stamp artifacts (render observations, browser steps) with the turn
      // ordinal so per-turn grouping (`promptIndex`) stays meaningful.
      browser.setActivePromptIndex(turnOrdinal);
      emitStatus(stepIndex, "running");
      const outcome = await handlers.onPrompt({ step, stepIndex, turnOrdinal });
      applyOutcome(state, outcome, turnOrdinal);
      // Before the error check: a cancelled turn has no error to report, and
      // continuing to the next step of a stopped run is the thing to avoid.
      if (outcome.cancelled)
        return { state, cancelled: true, setupFailure: false };
      if (outcome.iterationError) {
        emitStatus(stepIndex, "fail");
        recordFailedStep(
          state,
          step,
          stepIndex,
          outcome.iterationError,
          outcome,
        );
        recordSkippedSteps(
          state,
          steps,
          stepIndex + 1,
          `step ${stepIndex} errored: ${outcome.iterationError}`,
        );
        emitSkipped(stepIndex + 1);
        return {
          state,
          ...(outcome.timeout ? { timeout: outcome.timeout } : {}),
          iterationError: outcome.iterationError,
          iterationErrorDetails: outcome.iterationErrorDetails,
          ...(outcome.errorSource ? { errorSource: outcome.errorSource } : {}),
          ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
          ...(typeof outcome.errorHttpStatus === "number"
            ? { errorHttpStatus: outcome.errorHttpStatus }
            : {}),
          ...(outcome.errorInfra ? { errorInfra: outcome.errorInfra } : {}),
          setupFailure: outcome.setupFailure === true,
        };
      }
      // A widget rendered during this prompt turn may have emitted a `ui/message`
      // (auto-send on render). Drive it like an interact follow-up (R3).
      const followUpResult = await runFollowUps(
        `prompt`,
        stepIndex,
        turnOrdinal,
      );
      if (followUpResult) return followUpResult;
      emitStatus(stepIndex, "ok");
      continue;
    }

    if (isToolCallStep(step)) {
      browser.setActivePromptIndex(turnOrdinal);
      const presentApproval = async (approved: boolean): Promise<StepExecutorResult | undefined> => {
        try {
          await args.onScriptedApproval?.(step, approved);
        } catch {
          if (isAborted?.()) return { state, cancelled: true, setupFailure: false };
          const iterationError = `Could not present the saved approval for "${step.toolName}".`;
          emitStatus(stepIndex, "fail");
          recordFailedStep(state, step, stepIndex, iterationError);
          recordSkippedSteps(state, steps, stepIndex + 1, iterationError);
          emitSkipped(stepIndex + 1);
          return { state, iterationError, setupFailure: false };
        }
      };
      if (step.approval === "deny") {
        const serverKey = args.resolveDeniedToolServer?.(step);
        if (!serverKey || !state.toolDeclarations?.some(
          (tool) => tool.serverKey === serverKey && tool.name === step.toolName,
        )) {
          const iterationError = `Cannot replay a denial for "${step.toolName}" because the selected server does not declare it.`;
          emitStatus(stepIndex, "fail");
          recordFailedStep(state, step, stepIndex, iterationError);
          recordSkippedSteps(state, steps, stepIndex + 1, iterationError);
          emitSkipped(stepIndex + 1);
          return { state, iterationError, setupFailure: false };
        }
        const failure = await presentApproval(false);
        if (failure) return failure;
        const elapsedMs = Date.now() - startedAt;
        const denial: EvalTraceSpan = {
          id: crypto.randomUUID(),
          name: "Saved client approval denied",
          category: "step",
          authoredStepId: step.id,
          toolName: step.toolName,
          promptIndex: turnOrdinal,
          startMs: elapsedMs,
          endMs: elapsedMs,
          status: "ok",
        };
        state.spans.push(denial);
        args.onClientDecision?.(denial);
        emitStatus(stepIndex, "ok");
        continue;
      }
      emitStatus(stepIndex, "running");
      if (step.approval === "approve") {
        const failure = await presentApproval(true);
        if (failure) return failure;
      }
      const outcome = await handlers.onToolCall({
        step,
        stepIndex,
        turnOrdinal,
      });
      const callsBefore = state.toolCalls.length;
      applyOutcome(state, outcome, turnOrdinal);
      recordPinnedCall(state, { step, stepIndex, turnOrdinal, outcome, callsBefore });
      if (outcome.cancelled)
        return { state, cancelled: true, setupFailure: false };
      if (outcome.iterationError) {
        emitStatus(stepIndex, "fail");
        recordFailedStep(
          state,
          step,
          stepIndex,
          outcome.iterationError,
          outcome,
        );
        recordSkippedSteps(
          state,
          steps,
          stepIndex + 1,
          `step ${stepIndex} errored: ${outcome.iterationError}`,
        );
        emitSkipped(stepIndex + 1);
        return {
          state,
          ...(outcome.timeout ? { timeout: outcome.timeout } : {}),
          iterationError: outcome.iterationError,
          iterationErrorDetails: outcome.iterationErrorDetails,
          ...(outcome.errorSource ? { errorSource: outcome.errorSource } : {}),
          ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
          ...(typeof outcome.errorHttpStatus === "number"
            ? { errorHttpStatus: outcome.errorHttpStatus }
            : {}),
          ...(outcome.errorInfra ? { errorInfra: outcome.errorInfra } : {}),
          setupFailure: outcome.setupFailure === true,
        };
      }
      // A widget rendered by this pinned tool call may have emitted a `ui/message`.
      const followUpResult = await runFollowUps(
        `toolCall "${step.toolName}"`,
        stepIndex,
        turnOrdinal,
      );
      if (followUpResult) return followUpResult;
      emitStatus(stepIndex, "ok");
      continue;
    }

    if (isInteractStep(step)) {
      emitStatus(stepIndex, "running");
      const failuresBefore = state.interactionFailures.length;
      const { traceNote, code, reason } = await runInteractStep(step, stepIndex, turnOrdinal, browser, state, secretValues);
      if (traceNote) {
        const at = Date.now() - startedAt;
        const note: EvalTraceSpan = {
          id: crypto.randomUUID(), name: traceNote, category: "step", authoredStepId: step.id,
          toolName: step.toolName, promptIndex: turnOrdinal, startMs: at, endMs: at, status: "ok",
        };
        state.spans.push(note);
        args.onClientDecision?.(note);
      }
      if (code) return notRun(args, reason ?? code, stepIndex);
      if (state.interactionFailures.length > failuresBefore) {
        // Fail-fast: a failed interaction halts the run; later steps are Skipped.
        emitStatus(stepIndex, "fail");
        recordSkippedSteps(
          state,
          steps,
          stepIndex + 1,
          `interact "${step.toolName}" failed (step ${stepIndex})`,
        );
        emitSkipped(stepIndex + 1);
        break;
      }
      // Replay any widget `ui/message` follow-up this interaction emitted as a
      // real model turn — the headless analogue of Playground's
      // `useChat` auto-continue. The model runs and may call a tool (e.g.
      // `view-cart`), bucketed into THIS interact's turn so a later turn-scoped
      // assert sees it. The shared consumer is a no-op when nothing was admitted.
      const followUpResult = await runFollowUps(
        `interact "${step.toolName}"`,
        stepIndex,
        turnOrdinal,
      );
      if (followUpResult) return followUpResult;
      emitStatus(stepIndex, "ok");
      continue;
    }

    if (isAgentStep(step)) {
      emitStatus(stepIndex, "running");
      const followUp: { failed?: StepExecutorResult } = {};
      const agent = await runAgentStep({
        step,
        turnOrdinal,
        browser,
        model: handlers.onAgentModel,
        secrets: args.projectSecrets,
        now: () => Date.now() - startedAt,
        onSpan: (span) => {
          state.spans.push(span);
          args.onClientDecision?.(span);
        },
        // Follow-up turns run inside the step, so the agent decides their questions and approvals.
        afterAction: async () =>
          (followUp.failed = await runFollowUps("agent step", stepIndex, turnOrdinal)) !== undefined,
        isAborted,
      });
      recordToolCalls(state, turnOrdinal, agent.appToolCalls.map(widgetCallToToolCall));
      applyOutcome(state, { usage: agent.usage }, turnOrdinal);
      if (followUp.failed) return followUp.failed;
      if (agent.stopped) return { state, cancelled: true, setupFailure: false };
      const failure = agent.modelError ?? agent.failure;
      if (!failure) {
        emitStatus(stepIndex, "ok");
        continue;
      }
      emitStatus(stepIndex, "fail");
      recordSkippedSteps(state, steps, stepIndex + 1, `agent step failed (step ${stepIndex}): ${failure}`);
      emitSkipped(stepIndex + 1);
      if (agent.modelError) {
        const iterationError = `The agent step's model call failed: ${failure}`;
        recordFailedStep(state, step, stepIndex, iterationError, { errorSource: "model" });
        return { state, iterationError, errorSource: "model", setupFailure: false, ...(agent.errorInfra && { errorInfra: agent.errorInfra }) };
      }
      // Fail closed: an instruction nobody carried out never reads as passed.
      state.interactionFailures.push({ stepId: step.id, stepIndex, toolName: step.toolName ?? "agent step", reason: failure });
      break;
    }

    if (isAssertStep(step)) {
      emitStatus(stepIndex, "running");
      const cantRun = await runAssertStep(step, stepIndex, browser, state);
      if (cantRun !== undefined) return notRun(args, cantRun, stepIndex);
      const last = state.assertionResults[state.assertionResults.length - 1];
      if (last?.predicateResult?.status === "not_applicable") {
        emitStatus(stepIndex, "not_applicable");
        continue;
      }
      const gatingFailed =
        last &&
        !last.passed &&
        checkRole(last.predicateResult?.predicate) !== "advisory";
      if (gatingFailed) {
        // Fail-fast: a failed GATING assertion halts the run; later steps
        // are Skipped. An advisory (Warn) failure records the result and
        // continues — it must never halt a trial.
        emitStatus(stepIndex, "fail");
        recordSkippedSteps(
          state,
          steps,
          stepIndex + 1,
          `assert failed (step ${stepIndex}): ${last.reason}`,
        );
        emitSkipped(stepIndex + 1);
        break;
      }
      emitStatus(stepIndex, "ok");
      continue;
    }
  }

  // Clear so artifacts recorded after the step loop stay legacy-shaped. (Each
  // iteration uses a fresh browser session, so this is tidiness, not isolation;
  // the early-return error paths above don't bother — the browser is disposed.)
  browser.setActiveAuthoredStepId(null);

  return { state, setupFailure: false };
}

/**
 * The iteration verdict from the executor's state: ALL `assert` steps passed
 * AND no fail-closed interaction failure AND no fatal engine error. This is the
 * unified-model replacement for the old `evaluateMultiTurnResults` +
 * per-turn-checks + `scriptedCheckFailures` verdict spread.
 *
 * Note: an `iterationError` is supplied separately by the caller (it folds it
 * through `finalizePassedForEval` alongside `failOnToolError`); this helper
 * answers only "did the authored assertions all pass?".
 */
export function stepsVerdict(state: StepExecutionState): {
  passed: boolean;
  failedAsserts: StepAssertionResult[];
} {
  const failedAsserts = state.assertionResults.filter(
    (r) => !r.passed && checkRole(r.predicateResult?.predicate) !== "advisory",
  );
  const passed =
    failedAsserts.length === 0 && state.interactionFailures.length === 0;
  return { passed, failedAsserts };
}
