// Phase-4 PR1 (plan: please-do-a-sequential-fail-fast-verdict.md).
//
// The SINGLE verdict boundary. Extracted verbatim from the two post-loop 5-gate
// blocks in `evals-runner.ts` (`runLocalIteration` + `runHostedIterationWithBrowser`)
// so both legacy paths — and, later, the sequential `executeSteps` path — assemble
// the verdict through ONE code path. No second scorer.
//
// It is a PURE function: no browser, no runner, no `@/shared` cycle. The caller
// shapes the path-specific inputs (the widget-merged tool calls, the per-turn
// check results, the effective predicates, the gate's trace, the pinned/scripted
// failure arrays) and this owns the order-sensitive assembly:
//   matcher → case predicates → [case, …per-turn] ordering → finalizePassedForEval
//   → pinned-tool-error gate → scripted-check gate.
//
// Per-turn check RESULTS are passed in rather than computed here: the legacy
// runner already computes them from runner-only signals (`buildTurnCheckResults`),
// and the step path will supply already-executed check facts — this is the
// `checkResultsOverride` seam. Caller-specific behaviors are expressed by what
// the caller passes; both paths now thread pinned tool errors
// (`pinnedToolErrors` / `toolErrors`) since hosted runs pinned turns too.

import { webLedgerIncomplete } from "@/shared/eval-tool-call-projection";
import {
  evaluateMultiTurnResults,
  type MultiTurnEvaluationResult,
} from "./types";
import {
  buildIterationTranscript,
  evaluatePredicates,
  extractToolErrors,
  type IterationTranscript,
  type PredicateResult,
  type ToolErrorRecord,
} from "@/shared/eval-matching";
import { finalizePassedForEval } from "@mcpjam/sdk";
import {
  annotateToolCallsWithInventoryKeys,
  declarationsToToolInventory,
  extractTranscriptEvidence,
  toTranscriptToolInventory,
  withPinnedDeclarationInventory,
  type PinnedCallServerLink,
  type SelectionToolLike,
} from "./transcript-evidence";
import type { AgentActivityAssessment } from "./agent-activity";
import type { AccountRouting } from "./account-routing";
import { evaluateWithPinnedResults, type PinnedCallRecord } from "./pinned-call-grading";

type EvalArgs = Parameters<typeof evaluateMultiTurnResults>;
type TranscriptArgs = Parameters<typeof buildIterationTranscript>[0];
type FinalizeTrace = Parameters<typeof finalizePassedForEval>[0]["trace"];
type EffectivePredicates = Parameters<typeof evaluatePredicates>[1];

export interface EvalIterationVerdictInput {
  // ── matcher (tool-match summary + negative-test semantics) ──
  promptTurns: EvalArgs[0];
  /** Already widget-merged (`toolsCalledByPromptWithWidgets`). */
  toolsCalledByPrompt: EvalArgs[1];
  isNegativeTest: EvalArgs[2];
  matchOptions: EvalArgs[3];
  /**
   * True when the prepared tool set advertised skill tools — gates the matcher's
   * skill-call exemption (`evalContext.skillToolsActive`). Omitted / false ⇒
   * byte-identical matching (no exemption), so skill-free suites are unaffected.
   */
  skillToolsActive?: boolean;

  // ── per-turn check results (computed by the caller / step facts) ──
  /** Scope-tagged per-turn results, OR `[]` (hosted skips per-turn checks). */
  turnCheckResults: PredicateResult[];

  // ── case-level predicates ──
  /** `successPredicates` or the pinned-only `widgetRendered` default; `undefined` to skip. */
  effectivePredicates: EffectivePredicates | undefined;
  /** Gate trace + the case-predicate transcript inputs (built once by the caller). */
  trace: FinalizeTrace;
  usage: TranscriptArgs["usage"];
  renderObservations: TranscriptArgs["renderObservations"];
  /** Pinned tool errors threaded into the case-predicate transcript. */
  toolErrors?: ToolErrorRecord[];
  /**
   * The live tool registry as the runner had it THIS iteration, keyed by name.
   *
   * Absent ⇒ the transcript carries no inventory and every check that compares
   * a call against what the server DECLARED reports `status: "error"`. That is
   * the honest default for a caller that cannot say what the model was shown:
   * a rule about a declaration cannot be evaluated against no declaration, and
   * passing would read as "nothing was declared wrong".
   */
  selectionTools?: Record<string, SelectionToolLike>;
  /**
   * MCP `annotations` by tool name, from {@link collectToolAnnotations}.
   *
   * Separate from `selectionTools` because the AI SDK `ToolSet` drops them:
   * without this channel `destructiveHint` never reaches a check, however
   * plainly the server declared it.
   */
  selectionToolAnnotations?: Record<string, Record<string, unknown>>;
  toolDeclarations?: import("@mcpjam/sdk/predicates").TranscriptToolDeclaration[];
  declarationsCaptured?: "complete" | "partial" | "absent";
  accountRouting?: AccountRouting;
  connectionKeys?: ReadonlyMap<string, string>;
  pinnedCalls?: readonly PinnedCallRecord[];
  /**
   * The questions servers asked and the calls the client decided. Absent
   * where the runner could not see them, so the decision checks fail closed.
   */
  clientDecisions?: IterationTranscript["clientDecisions"];

  // ── gates ──
  iterationError: string | undefined;
  failOnToolError: boolean;
  /** Pinned (model-free) tool errors — invisible to the trace gate, so they
   *  need this explicit channel to the `failOnToolError` gate. */
  pinnedToolErrors: ToolErrorRecord[];
  /** Widget interaction-check failures, AFTER the caller flushed active checks. */
  scriptedCheckFailures: { toolName: string; reason: string }[];
  /** Absent means "do not ask". @see assessAgentActivity */
  agentActivity?: AgentActivityAssessment;
}

/**
 * The gate inputs the verdict read, handed out for the platform score rows.
 * Declared here, not beside the rows, so this module still never sees the
 * score contract: the rows are built FROM this, never read back by it.
 */
export type PlatformGateEvidence = {
  failOnToolError: boolean;
  trace: FinalizeTrace;
  pinnedToolErrors: readonly ToolErrorRecord[];
  iterationError: string | undefined;
  scriptedCheckFailures: ReadonlyArray<{ toolName: string; reason: string }>;
};

export interface EvalIterationVerdict {
  /**
   * The matcher result. `passed` is the MATCHER verdict (un-gated) — mirroring
   * the legacy ordering where `promptTraceSummaries` is built before the gated
   * verdict is reflected back. The caller assigns `evaluation.passed = passed`
   * after building its summaries.
   */
  evaluation: MultiTurnEvaluationResult & { receiptError?: string };
  /** The fully-gated pass/fail. */
  passed: boolean;
  /** `[…case-level, …per-turn]` — the persisted `metadata.predicates` ordering. */
  predicateResults: PredicateResult[];
  /**
   * The gate inputs the checks above read, for the platform score rows. Rows
   * built from the same evidence cannot disagree with this verdict.
   */
  platformGates: PlatformGateEvidence;
}

const receiptChecks = new Set([
  "toolCalledWith", "toolCalledAtLeastOnce", "toolNeverCalled", "onlyToolsCalled",
  "firstToolWas", "noToolErrors", "toolLatencyUnder", "toolResultContains",
  "toolResultMatchesSchema", "toolResultSizeUnder", "argumentsMatchToolSchema",
  "toolInputMatches", "toolResultMatches", "noRepeatedIdenticalCall",
  "toolCallCountUnder", "toolCalledBefore", "noDeprecatedToolCalled",
  "noDestructiveToolCalled", "toolErrorNamesInput", "fullPageHasContinuation",
]);

export function buildEvalIterationVerdict(
  input: EvalIterationVerdictInput,
): EvalIterationVerdict {
  const evaluation = evaluateMultiTurnResults(
    input.promptTurns,
    input.toolsCalledByPrompt,
    input.isNegativeTest,
    input.matchOptions,
    {
      skillToolsActive: input.skillToolsActive === true,
      // The failures the `failOnToolError` gate reads: a failed call followed
      // by an identical one is then graded as a retry, not as an extra.
      toolErrors: extractToolErrors(input.trace),
    },
  );

  // Extracted once, outside the `effectivePredicates` guard's branch, so the
  // capture states describe THIS iteration rather than whether anybody
  // happened to author a check over it.
  const evidence = extractTranscriptEvidence(input.trace, input.accountRouting, input.connectionKeys);
  const caseToolInventory = input.selectionTools
    ? withPinnedDeclarationInventory(
        toTranscriptToolInventory(
          input.selectionTools,
          input.selectionToolAnnotations,
          {
            toolDeclarations: input.toolDeclarations,
            connectionKeys: input.connectionKeys,
          },
        ),
        input.toolDeclarations,
        input.pinnedCalls,
      )
    : input.declarationsCaptured === "complete" && input.toolDeclarations
      ? declarationsToToolInventory(input.toolDeclarations)
      : undefined;
  const casePinnedCalls = projectPinnedCallsToCaseIndices(
    input.pinnedCalls,
    evaluation.promptSummaries,
  );
  const casePredicateResults = input.effectivePredicates?.length
    ? evaluateWithPinnedResults(
        withClientDecisions(buildIterationTranscript({
          trace: input.trace as TranscriptArgs["trace"],
          // `evaluation.toolsCalled` already includes widget calls (merged into
          // the matcher input by the caller).
          toolCalls: annotateToolCallsWithInventoryKeys(
            evaluation.toolsCalled,
            input.trace,
            input.accountRouting,
            casePinnedCalls,
            caseToolInventory,
          ),
          usage: input.usage,
          renderObservations: input.renderObservations,
          // Pinned turns have no trace; thread their tool errors explicitly.
          ...(input.toolErrors !== undefined
            ? { toolErrors: input.toolErrors }
            : {}),
          toolResults: evidence.toolResults,
          resultsCaptured: evidence.resultsCaptured,
          toolCallTimings: evidence.toolCallTimings,
          timingsCaptured: evidence.timingsCaptured,
          toolDeclarations: input.toolDeclarations,
          declarationsCaptured: input.declarationsCaptured,
          ...(caseToolInventory !== undefined
            ? { toolInventory: caseToolInventory }
            : {}),
        }), input.clientDecisions),
        input.effectivePredicates,
        input.pinnedCalls,
      )
    : [];

  // Case-level + per-turn (scope-tagged) results gate AND persist together, in
  // `[case, …per-turn]` order (NOT execution order).
  const messages = Array.isArray(input.trace)
    ? input.trace
    : typeof input.trace === "object" ? input.trace?.messages : undefined;
  const receiptError = webLedgerIncomplete(messages ?? [])
    ? "The turn's tool call record is incomplete."
    : undefined;
  const predicateResults = [...casePredicateResults, ...input.turnCheckResults].map(
    (result) => receiptError && receiptChecks.has(result.predicate.type)
      ? { ...result, passed: false, status: "error" as const, reason: receiptError }
      : result,
  );

  // Advisory predicate results still persist on `predicateResults` (and
  // project as advisory score rows). `finalizePassedForEval` ignores them,
  // so a Warn/Report failure never fails the hosted trial.
  let passed = finalizePassedForEval({
    matchPassed: !receiptError && evaluation.passed,
    trace: input.trace,
    iterationError: input.iterationError,
    failOnToolError: input.failOnToolError,
    predicateResults,
  });

  // A failed per-turn cycle (`iterationError`) must not sneak through as a
  // pass on negative / zero-expected-tool cases. Checked here on its own
  // because the shared gate skips it whenever `failOnToolError` is false, and
  // turning that off forgives a tool that answered with an error, not a turn
  // that never finished.
  if (passed && input.iterationError?.trim()) {
    passed = false;
  }

  // A pinned (model-free) tool call's error never enters the trace, so the
  // `failOnToolError` trace gate is blind to it — apply it explicitly.
  if (passed && input.failOnToolError && input.pinnedToolErrors.length > 0) {
    passed = false;
  }

  // Widget interaction checks: a failed assertion — or a group whose widget
  // never rendered — fails the iteration unconditionally (the assertion is the
  // test). The caller flushes active checks before passing `scriptedCheckFailures`.
  if (passed && input.scriptedCheckFailures.length > 0) {
    passed = false;
  }

  // Nothing ran. Enforced here as well as by a score row, because under
  // `shadow` and `off` grading the rows decide nothing and this boolean does.
  if (passed && input.agentActivity?.status === "no_agent_activity") {
    passed = false;
  }

  return {
    evaluation: receiptError ? { ...evaluation, passed: false, receiptError } : evaluation,
    passed,
    predicateResults,
    platformGates: {
      failOnToolError: input.failOnToolError,
      trace: input.trace,
      pinnedToolErrors: input.pinnedToolErrors,
      iterationError: input.iterationError,
      scriptedCheckFailures: input.scriptedCheckFailures,
    },
  };
}

function projectPinnedCallsToCaseIndices(
  pinnedCalls: readonly PinnedCallRecord[] | undefined,
  promptSummaries: readonly {
    promptIndex: number;
    actualToolCalls: readonly unknown[];
  }[],
): PinnedCallServerLink[] | undefined {
  if (!pinnedCalls?.length) return undefined;
  const turnOffsets = new Map<number, number>();
  let offset = 0;
  for (const summary of promptSummaries) {
    turnOffsets.set(summary.promptIndex, offset);
    offset += summary.actualToolCalls.length;
  }
  const projected: PinnedCallServerLink[] = [];
  for (const pinned of pinnedCalls) {
    if (pinned.turnOrdinal === undefined || pinned.callIndices.length === 0) {
      continue;
    }
    const start = turnOffsets.get(pinned.turnOrdinal);
    if (start === undefined) continue;
    projected.push({
      toolName: pinned.toolName,
      declaredServerKey: pinned.declaredServerKey,
      // `mergeToolCallsByPromptIndex` places a turn's base (pinned) calls
      // before any widget calls merged into the same turn.
      callIndices: pinned.callIndices.map((_, i) => start + i),
    });
  }
  return projected.length > 0 ? projected : undefined;
}

function withClientDecisions(
  transcript: IterationTranscript,
  clientDecisions: IterationTranscript["clientDecisions"],
): IterationTranscript {
  return clientDecisions ? { ...transcript, clientDecisions } : transcript;
}
