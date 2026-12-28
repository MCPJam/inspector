import { signBenchmark, type BenchmarkLaunch } from "./benchmark-launch.js";
import { isDeepStrictEqual } from "node:util";
import {
  readClimbServerInstructionLabel,
  type ClimbServerInstructionLabel,
} from "./climb-server-instruction-label.js";
import { liveSkillTarget, previewTrace, type ManualSkills, type PreviewSkillTarget } from "./experiment-skill-evidence.js";
import type { EvalAccountPlan, EvalAccountSelection } from "./suite-account-choices.js";
import {
  readFrozenCodeGrading,
  type FrozenCodeGrading,
} from "./sandbox-phases/frozen-config.js";
import { codeEvaluatorRunRefusalError } from "./sandbox-phases/run-refusal.js";
import {
  asJourneyRefusal,
  journeyMockRunSchema,
  journeyReferenceSchema,
  missingJourneyIsolation,
  signJourneyLaunch,
  type HostedJourneyLaunch,
  type ScriptedJourneySelection,
} from "./scripted-journey-launch.js";
import { asCapacityRouteError } from "../../utils/capacity-route-error.js";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";
import type { EvalInfraError } from "@/shared/eval-infra-error";
import type { ModelMessage } from "ai";
import {
  inputAnswersSchema,
  type CreditRecovery,
  type EvalRunMode,
  type ResolvedExecutionBudgets,
} from "@mcpjam/sdk/contract";
import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import type { ConvexHttpClient } from "convex/browser";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { PromptTraceSummary } from "@/shared/eval-trace";
import type { EvalTraceWidgetSnapshot } from "@/shared/eval-trace";
import type {
  RunnerBrowserInteractionStep,
  RunnerWidgetRenderObservation,
} from "@/shared/eval-trace";
import { isModelFree, type PromptTurn, type TestStep } from "@/shared/steps";
import type { UsageTotals } from "./types";
import type { EvalTraceModelSource } from "./persist-eval-trace.js";
import { logger } from "../../utils/logger";
import type { ServerToolSnapshot } from "../../utils/export-helpers.js";
import { sanitizeForConvexTransport } from "./convex-sanitize.js";
import type { RunPinnedPluginVersion } from "./run-plugin-snapshot.js";
import { finalizeEvalIteration } from "./finalize-iteration.js";
import type { AppEvidence } from "./app-evidence.js";
import { assertLiveSkillRowOpen, failLiveSkillStart, LiveSkillStartError } from "./live-skill-start.js";
import { forgetShadowMismatchRun } from "./shadow-mismatch.js";
import { findPrecreatedIterationByCase } from "./precreated-iteration.js";
import { retrySuiteStartOnConflict } from "./suite-start-retry.js";
import { retryIterationWrite } from "./retry-iteration-write.js";
import { rerunRefusalError } from "./rerun-refusal.js";
import { resumeRefusalError } from "./resume-refusal.js";
import { launchServersChangedError } from "./launch-servers-changed.js";
import { mockSignInRefusalError } from "./mock-sign-in-refusal.js";
import { platformFeeRefusalError } from "./platform-fee-refusal.js";
import { localHarnessCapabilities, runnerCapabilities } from "./runner-capabilities.js";
import { EVAL_SERVER_SKILLS_CAPABILITY } from "./server-skill-manifest.js";
import { hasServiceCredential } from "../service-credential.js";
import type { RunCiMetadata, RunLauncher } from "../../utils/launch-context.js";
import type {
  IterationEffort,
  IterationStatus as ContractIterationStatus,
} from "@mcpjam/sdk/contract";
import { resolveCaseSuccessPredicates } from "@/shared/eval-matching";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { ConvexError } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { asAiRefusalRouteError } from "../../utils/ai-refusal-route-error.js";
import { randomUUID } from "node:crypto";
import {
  readStoredLegacySelection,
  readStoredModelSelection,
} from "../../utils/model-resolution-local.js";
import {
  environmentLaunchConflictError,
  environmentLaunchRejectionError,
  environmentModelRequiredError,
  isEnvironmentLaunchConflict,
} from "../environments/resolve.js";

/**
 * The canonical lifecycle vocabulary — `setup_failed` and `skipped` included.
 * The recorder is a pass-through to {@link finalizeEvalIteration}, so a
 * narrower union here would silently reject the classification a runner made.
 */
type IterationStatus = ContractIterationStatus;
// Run-level (not per-iteration) terminal stop reason, threaded into the
// suite-run finalize so the dashboard can show why a run stopped.
type RunStopReason = "user_cancelled" | "run_timeout" | "iteration_timeout";
type ExecutionType = "model" | "model_free" | "harness";
const failNativeStart = makeFunctionReference<
  "mutation", { iterationId: string; attemptId: string; error: string }, boolean
>("testSuites:failNativeIterationStart");
const RUNTIME_TELEMETRY_TIMEOUT_MS = 2_000;

/**
 * When a Convex mutation rejects because a billing/entitlement cap was hit
 * (e.g. `maxEvalIterationsPerMonth`), the structured payload lives on
 * `ConvexError.data`. Re-emit it as a 402 `WebRouteError` carrying that exact
 * payload in `details`, so the route serializes it onto the JSON body and the
 * client can rebuild a ConvexError and render the proper upgrade message —
 * instead of collapsing it into a generic 500 where the billing fields are
 * lost. Returns null for any non-billing error so callers fall through to
 * their normal handling.
 */
export function asBillingRouteError(error: unknown): WebRouteError | null {
  if (!(error instanceof ConvexError)) {
    return null;
  }
  const data = error.data as { code?: unknown; message?: unknown } | undefined;
  if (
    !data ||
    typeof data !== "object" ||
    (data.code !== "billing_limit_reached" &&
      data.code !== "billing_feature_not_included")
  ) {
    return null;
  }
  const message =
    typeof data.message === "string" && data.message.length > 0
      ? data.message
      : "Your plan limit was reached.";
  return new WebRouteError(
    402,
    ErrorCode.BILLING_LIMIT_REACHED,
    message,
    data as Record<string, unknown>,
  );
}

type SuiteRunEnvironmentSnapshot = {
  servers: string[];
  serverBindings?: Array<{
    serverName: string;
    projectServerId?: string;
    workspaceServerId?: string;
  }>;
};

export type ExperimentLaunch = import("@mcpjam/sdk/platform").PlatformExperimentLaunch & { climbId: string };
type VerifyCompletion = (manager: import("../../routes/v1/climb-target.js").TargetManager) => Promise<void>;
type ArmPreflight = Parameters<typeof import("./experiment-journey.js").runBoundedExperimentCell>[0]["preflight"];

export type RoundLaunch = {
  admissionClient?: ConvexHttpClient;
  reviewed?: { hostConfig: Record<string, unknown>; caseIds: string[]; repetitions: number };
  verifyFresh?: (confirm: VerifyCompletion) => Promise<void>;
  request: ExperimentLaunch;
  serverId: string;
  journeyReference?: import("./journey-reference-server.js").JourneyReferencePin;
  register: (runId: string) => Promise<{ number: number; ownsExecution?: boolean; preflight?: ArmPreflight; verifyCompletion?: VerifyCompletion }>;
};

export type SuiteRunRecorder = {
  reviewedBenchmarkCell?: true;
  benchmarkJourney?: BenchmarkLaunch & { dispatchClient: ConvexHttpClient };
  journeySkillTarget?: PreviewSkillTarget;
  armExecution?: { ownsExecution: boolean; preflight?: ArmPreflight };
  runId: string;
  suiteId: string;
  /** EFTW-90: the run's frozen code evaluators and scripts, from the start response. */
  experiment?: ExperimentLaunch & { serverId: string; number: number; parentMockVersion?: number };
  climbServerInstructionLabel?: ClimbServerInstructionLabel;
  previewSkillTarget?: PreviewSkillTarget;
  codeGrading?: FrozenCodeGrading;
  beginExecutionAttempt?(args: {
    caseCount: number;
    repetitionCount: number;
    renderConcurrencyLimit: number;
    modelIdentifiers: Array<{ provider: string; model: string }>;
  }): Promise<void>;
  executionAttemptIdFor?(iterationId: string): string | undefined;
  hostConfigIdFor?(iterationId: string): string | undefined;
  nativeStartRefusalFor?(iterationId: string): Error | undefined;
  startIteration(args: {
    testCaseId?: string;
    testCaseSnapshot?: {
      title: string;
      query: string;
      provider: string;
      model: string;
      runs?: number;
      expectedToolCalls: Array<{
        toolName: string;
        arguments: Record<string, any>;
      }>;
      isNegativeTest?: boolean; // When true, test passes if NO tools are called
      expectedOutput?: string;
      promptTurns?: PromptTurn[];
      steps?: TestStep[];
      advancedConfig?: Record<string, unknown>;
    };
    iterationNumber: number;
    startedAt: number;
    executionType?: ExecutionType;
    requireRuntimeStartAck?: boolean;
  }): Promise<string | undefined>;
  finishIteration(args: {
    incompleteSkillListing?: boolean;
    incompleteToolListing?: boolean;
    iterationId?: string;
    passed: boolean;
    toolsCalled: Array<{
      toolName: string;
      arguments: Record<string, any>;
    }>;
    usage: UsageTotals;
    messages: ModelMessage[];
    traceMessagePromptIndices?: ReadonlyMap<ModelMessage, number>;
    /** Effective model used by the iteration; persisted on the eval session. */
    modelId?: string;
    /** Whose spend that model was, on the eval session; absent is MCPJam's. */
    modelSource?: EvalTraceModelSource;
    spans?: EvalTraceSpan[];
    requestPayloads?: LiveChatTraceRequestPayloadEntry[];
    /** Each harness turn's MCP route, by promptIndex. Pass-through. */
    harnessMcpByPromptIndex?: ReadonlyMap<number, HarnessMcpAtTurn>;
    /** The skills every turn of the iteration ran with. Pass-through. */
    skillsAtTurn?: Array<Record<string, unknown>>;
    prompts?: PromptTraceSummary[];
    widgetSnapshots?: EvalTraceWidgetSnapshot[];
    /**
     * Resolved system prompt for the eval session. Forwarded to
     * `persistEvalTraceFanout` → `appendEvalTurnTrace.systemPrompt`,
     * which the backend persists to `chatSessions.systemPrompt` with
     * first-write-wins semantics. Replaces the persistence-side
     * `{role:"system", ...}` prepend each runner used to splice into
     * `messages`.
     */
    systemPrompt?: string;
    /**
     * PR 6b: browser-rendered MCP App eval artifacts (runner-local shape).
     * Pure pass-through — `finishIteration` forwards them to
     * `finalizeEvalIteration`, which owns screenshot upload + serialization.
     */
    widgetRenderObservations?: RunnerWidgetRenderObservation[];
    browserInteractionSteps?: RunnerBrowserInteractionStep[];
    /** The iteration's App evidence. Pure pass-through. */
    appEvidence?: AppEvidence;
    /**
     * Iteration replay `.webm` bytes. Pure pass-through to
     * `finalizeEvalIteration`, which uploads it (best-effort) alongside the
     * screenshots.
     */
    videoBytes?: Buffer | null;
    /**
     * The Convex bearer the screenshot and replay uploads authenticate with.
     * Pure pass-through to `finalizeEvalIteration`.
     */
    convexAuthToken?: string;
    /** Explicit harness lifecycle status; never infer it from the verdict. */
    status: IterationStatus;
    /** What the person's side took. Pure pass-through to `finalizeEvalIteration`. */
    effort?: IterationEffort;
    startedAt?: number;
    error?: string;
    errorDetails?: string;
    /** OUR infrastructure failed this trial; only with `status: "failed"`. */
    infraError?: EvalInfraError;
    resultSource?: "reported" | "derived";
    // Scalar signals (argumentMismatchCount, host exposure counts, …) plus the
    // nested `predicates: PredicateResult[]` rows. Persisted to
    // `testIteration.metadata`; the Convex validator accepts nested values.
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  /**
   * True once a write learned the run (or its suite) was deleted. The runner
   * polls this so a deletion seen by an iteration write stops the whole run,
   * not just that iteration's writes. Optional: provided recorders may omit it.
   */
  isRunDeleted?(): boolean;
  finalize(args: {
    status: "completed" | "failed" | "cancelled" | "timed_out";
    summary?: {
      total: number;
      passed: number;
      failed: number;
      passRate: number;
    };
    notes?: string;
    stopReason?: RunStopReason;
    /**
     * The credit refusal's recovery when a credit stop finalized this run, so
     * the backend records it on the run (`updateTestSuiteRun.creditRecovery`)
     * and every reader gets the step without walking iterations. Forwarded
     * as-is; the backend rebuilds the link server-side.
     */
    creditRecovery?: CreditRecovery;
  }): Promise<void>;
};

function isSuiteRunEnvironmentSnapshot(
  value: unknown,
): value is SuiteRunEnvironmentSnapshot {
  if (!value || typeof value !== "object") {
    return false;
  }
  const environment = value as SuiteRunEnvironmentSnapshot;
  return (
    Array.isArray(environment.servers) &&
    environment.servers.every((server) => typeof server === "string")
  );
}

export const createSuiteRunRecorder = ({
  liveSkillsEnabled,
  recordClimbEvidence,
  convexClient,
  suiteId,
  runId,
}: {
  convexClient: ConvexHttpClient;
  suiteId: string;
  runId: string;
  liveSkillsEnabled?: true;
  recordClimbEvidence?: boolean;
}): SuiteRunRecorder => {
  let runDeleted = false; // Track if run was deleted
  let runtimeAttempt:
    | { attemptId: string; monotonicStartedAt: number }
    | undefined;
  const iterationRuntime = new Map<
    string,
    {
      executionType: ExecutionType;
      startOffsetMs: number;
      attemptId: string;
      nativeAdmitted: boolean;
    }
  >();
  const iterationHostConfigIds = new Map<string, string>();
  let runtimeAttemptFailure: unknown;
  let requestedAttemptId: string | undefined;
  const nativeStartRefusals = new Map<string, Error>();
  const pendingRuntimeWrites = new Set<Promise<void>>();

  const warnRuntimeFailure = (message: string, error: unknown) => {
    logger.warn(message, {
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const runRuntimeTelemetry = async <T>(
    operation: () => Promise<T>,
    failureMessage: string,
  ): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const settled = Promise.resolve()
      .then(operation)
      .then(
        (value) => ({ kind: "success" as const, value }),
        (error) => ({ kind: "failure" as const, error }),
      );
    const deadline = new Promise<{ kind: "timeout" }>((resolve) => {
      timeout = setTimeout(
        () => resolve({ kind: "timeout" }),
        RUNTIME_TELEMETRY_TIMEOUT_MS,
      );
    });
    const result = await Promise.race([settled, deadline]);
    if (timeout) clearTimeout(timeout);
    if (result.kind === "success") {
      return { ok: true, value: result.value };
    }
    const error =
      result.kind === "timeout"
        ? new Error(
            `runtime telemetry timed out after ${RUNTIME_TELEMETRY_TIMEOUT_MS}ms`,
          )
        : result.error;
    warnRuntimeFailure(failureMessage, error);
    return { ok: false, error };
  };

  const trackRuntimeWrite = (write: Promise<unknown>) => {
    const tracked = write.then(() => undefined);
    pendingRuntimeWrites.add(tracked);
    void tracked.finally(() => pendingRuntimeWrites.delete(tracked));
  };

  return {
    runId,
    suiteId,
    isRunDeleted: () => runDeleted,
    executionAttemptIdFor(iterationId) {
      return iterationRuntime.get(iterationId)?.attemptId;
    },
    hostConfigIdFor(iterationId) {
      return iterationHostConfigIds.get(iterationId);
    },
    nativeStartRefusalFor: (iterationId) => nativeStartRefusals.get(iterationId),
    async beginExecutionAttempt(metadata) {
      runtimeAttempt = undefined;
      runtimeAttemptFailure = undefined;
      iterationRuntime.clear();
      iterationHostConfigIds.clear();
      nativeStartRefusals.clear();
      const attemptId = randomUUID();
      requestedAttemptId = attemptId;
      try {
        const currentRunResult = await runRuntimeTelemetry(
          () =>
            convexClient.query("testSuites:getTestSuiteRun" as any, { runId }),
          "[evals] Failed to read current runtime attempt",
        );
        if (!currentRunResult.ok) {
          runtimeAttemptFailure = currentRunResult.error;
          return;
        }
        const currentRun = currentRunResult.value;
        const beginResult = await runRuntimeTelemetry(
          () =>
            convexClient.mutation("testSuites:beginEvalRuntimeAttempt" as any, {
              runId,
              attemptId,
              ...(currentRun?.runtimeSummary?.attemptId
                ? { previousAttemptId: currentRun.runtimeSummary.attemptId }
                : {}),
              ...metadata,
            }),
          "[evals] Failed to begin runtime telemetry",
        );
        if (!beginResult.ok) {
          runtimeAttemptFailure = beginResult.error;
          return;
        }
        runtimeAttempt = { attemptId, monotonicStartedAt: performance.now() };
      } catch (error) {
        runtimeAttemptFailure = error;
        warnRuntimeFailure("[evals] Failed to begin runtime telemetry", error);
      }
    },
    async startIteration({
      testCaseId,
      testCaseSnapshot,
      iterationNumber,
      startedAt,
      executionType = "model",
      requireRuntimeStartAck = false,
    }) {
      if (runDeleted) {
        // Silently skip if run was deleted
        return undefined;
      }

      let claimedIterationId: string | undefined;
      let startConfirmed = false;
      try {
        // Pair this repetition with its pre-created row.
        const response = await convexClient.query(
          "testSuites:getTestSuiteRunDetails" as any,
          { runId },
        );
        // A deleted run answers null (PLB-52) rather than throwing.
        if (response === null) {
          runDeleted = true;
          return undefined;
        }

        const matchingIteration = findPrecreatedIterationByCase(
          response?.iterations || [],
          { testCaseId, testCaseSnapshot, iterationNumber },
        );

        if (!matchingIteration) {
          logger.error(
            "[evals] Could not find pre-created iteration for",
            undefined,
            {
              testCaseId,
              testCaseSnapshot,
              iterationNumber,
            },
          );
          return undefined;
        }

        // The start can commit even when its response never arrives.
        if (requireRuntimeStartAck || liveSkillsEnabled) claimedIterationId = matchingIteration._id;
        // Native admission records the epoch and running status atomically below.
        if (!requireRuntimeStartAck) {
          if (liveSkillsEnabled) assertLiveSkillRowOpen(matchingIteration);
          const row = await convexClient.mutation("testSuites:startTestIteration" as any, {
            iterationId: matchingIteration._id,
          });
          if (liveSkillsEnabled) assertLiveSkillRowOpen(row);
          startConfirmed = true;
        }
        if (claimedIterationId && !runtimeAttempt) {
          throw runtimeAttemptFailure ?? new Error("The Eval could not start. Try the run again.");
        }

        if (runtimeAttempt) {
          const attempt = runtimeAttempt;
          const iterationId = matchingIteration._id as string;
          const startOffsetMs = Math.max(
            0,
            performance.now() - attempt.monotonicStartedAt,
          );
          const runtimeStartWrite = runRuntimeTelemetry(
            () =>
              convexClient.mutation(
                "testSuites:recordEvalIterationRuntimeStart" as any,
                {
                  iterationId,
                  attemptId: attempt.attemptId,
                  ...(requireRuntimeStartAck ? { admitNativeHarness: true } : {}),
                  executionType,
                  startOffsetMs,
                },
              ),
            "[evals] Failed to record iteration runtime start",
          );
          if (requireRuntimeStartAck || liveSkillsEnabled) {
            const acknowledgement = await runtimeStartWrite;
            if (!acknowledgement.ok) throw acknowledgement.error;
          } else if (recordClimbEvidence) {
            await runtimeStartWrite;
          } else {
            trackRuntimeWrite(runtimeStartWrite);
          }
          iterationRuntime.set(iterationId, {
            executionType,
            startOffsetMs,
            attemptId: attempt.attemptId,
            nativeAdmitted: requireRuntimeStartAck,
          });
        }

        if (typeof matchingIteration.hostConfigId === "string") {
          iterationHostConfigIds.set(
            matchingIteration._id as string,
            matchingIteration.hostConfigId,
          );
        }

        return matchingIteration._id as string;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);

        if (requireRuntimeStartAck && claimedIterationId && requestedAttemptId) {
          await convexClient.mutation(failNativeStart, {
            iterationId: claimedIterationId,
            attemptId: requestedAttemptId,
            error: errorMessage,
          });
          nativeStartRefusals.set(claimedIterationId, new Error(errorMessage));
          return claimedIterationId;
        }

        if (error instanceof LiveSkillStartError) throw error;
        const gone = errorMessage.includes("not found") || errorMessage.includes("unauthorized");
        if (claimedIterationId && liveSkillsEnabled && !requireRuntimeStartAck && (startConfirmed || !gone)) {
          return failLiveSkillStart(convexClient, claimedIterationId, startedAt, error);
        }

        if (gone) {
          runDeleted = true;
          // Silently skip - run was likely cancelled/deleted
          return undefined;
        }

        logger.error(
          "[evals] Failed to record iteration start:",
          error,
        );
        if (requireRuntimeStartAck || liveSkillsEnabled) throw error;
        return undefined;
      }
    },
    async finishIteration(params) {
      if (runDeleted) {
        return;
      }
      const runtime = params.iterationId
        ? iterationRuntime.get(params.iterationId)
        : undefined;
      const attemptId = runtime?.nativeAdmitted ? runtime.attemptId : undefined;
      if (params.iterationId && runtimeAttempt) {
        if (runtime) {
          const endOffsetMs = Math.max(
            runtime.startOffsetMs,
            performance.now() - runtimeAttempt.monotonicStartedAt,
          );
          trackRuntimeWrite(
            runRuntimeTelemetry(
              () =>
                retryIterationWrite(() =>
                  convexClient.mutation(
                    "testSuites:recordEvalIterationRuntimeEnd" as any,
                    {
                      iterationId: params.iterationId,
                      attemptId: runtimeAttempt.attemptId,
                      executionType: runtime.executionType,
                      executionOutcome: params.status,
                      startOffsetMs: runtime.startOffsetMs,
                      endOffsetMs,
                    },
                  ),
                ),
              "[evals] Failed to record iteration runtime end",
            ),
          );
          iterationRuntime.delete(params.iterationId);
        }
      }
      await finalizeEvalIteration({
        convexClient,
        ...params,
        ...(liveSkillsEnabled ? previewTrace(params) : {}),
        ...(attemptId ? { attemptId } : {}),
        // Suite-run-scoped short-circuit: flip the recorder's
        // `runDeleted` flag when the shared finalize step sees a
        // "not found" / "unauthorized" / "cancelled" update error so
        // subsequent calls on this recorder no-op. The quick-run
        // direct path (no recorder) passes no callback.
        onRunDeleted: () => {
          runDeleted = true;
        },
      });
    },
    async finalize({ status, summary, notes, stopReason, creditRecovery }) {
      // Drop this run's shadow-mismatch bookkeeping FIRST, and unconditionally.
      //
      // `shadow-mismatch.ts` keeps a per-run dedupe set so one comparison is
      // reported once rather than once per iteration; without a matching
      // forget, that map is a leak that grows for the life of the process —
      // one entry per run, one entry per (iteration, kind) inside it. It was
      // harmless while no cohort produced score rows and stops being harmless
      // the moment the observation window raises the volume, which is why the
      // fix lands BEFORE the window rather than after someone notices.
      //
      // Before the early return, because a deleted run still had comparisons
      // recorded against it, and in a `finally` because a failed finalize is
      // exactly when the entry would otherwise be stranded.
      try {
        if (runDeleted) {
          // Silently skip if run was deleted
          return;
        }

        if (runtimeAttempt) {
          await Promise.allSettled([...pendingRuntimeWrites]);
          try {
            await runRuntimeTelemetry(
              () =>
                convexClient.mutation(
                  "testSuites:finalizeEvalRuntimeAttempt" as any,
                  {
                    runId,
                    attemptId: runtimeAttempt.attemptId,
                    totalElapsedMs: Math.max(
                      0,
                      performance.now() - runtimeAttempt.monotonicStartedAt,
                    ),
                    interrupted:
                      status === "cancelled" || status === "timed_out",
                  },
                ),
              "[evals] Failed to finalize runtime telemetry",
            );
          } catch (error) {
            warnRuntimeFailure(
              "[evals] Failed to finalize runtime telemetry",
              error,
            );
          }
        }

        const finalizeArgs = { runId, status, summary, notes, stopReason };
        const update = (args: Record<string, unknown>) =>
          convexClient.mutation("testSuites:updateTestSuiteRun" as any, args);
        try {
          // Only present on a credit stop. A backend that predates the field,
          // or that rejects a key inside it, refuses the whole update, so the
          // run is finalized again without it and keeps its terminal status
          // and the note instead of staying `running`.
          await update(
            creditRecovery ? { ...finalizeArgs, creditRecovery } : finalizeArgs,
          ).catch((error: unknown) => {
            const message = String(error);
            if (
              !creditRecovery ||
              !/\bArgumentValidationError\b/.test(message) ||
              !message.includes("creditRecovery")
            ) {
              throw error;
            }
            return update(finalizeArgs);
          });
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);

          // Check if run was deleted/not found
          if (
            errorMessage.includes("not found") ||
            errorMessage.includes("unauthorized")
          ) {
            runDeleted = true;
            // Silently skip - run was likely cancelled/deleted
            return;
          }

          logger.error(
            "[evals] Failed to finalize suite run:",
            new Error(errorMessage),
          );
        }
      } finally {
        forgetShadowMismatchRun(runId);
      }
    },
  };
};

// `RUNNER_CAPABILITIES` moved to `./runner-capabilities.ts` when the pre-run
// disclosure route (G4c) became its second caller — see that module's header
// for why both callers must send the identical list, and why a route must not
// import this one to get it.

/**
 * Run origin, PAIRED WITH THE PROOF that the caller may write it.
 *
 * `'benchmark'` is not a label like the others: a run carrying it is dropped
 * from every project list and never notifies, so asserting it is a way to bury
 * a run teammates should see. The backend therefore stopped taking it on trust
 * (`convex/testSuites.ts`, `requireBenchmarkRunForHiddenSource`) — it now wants
 * the `benchmarkRunId` of the live parent the caller can already reach, and
 * refuses a missing or terminal one.
 *
 * Expressed as a UNION rather than a pair of independent optionals so the
 * requirement is a type error here instead of a `FORBIDDEN` from Convex after
 * the child has already been dispatched. The other sources cannot carry an id
 * at all (`never`): it is meaningless without the hidden source, and a caller
 * that sends one is confused about which of the two run ids it holds.
 *
 * ONE definition, shared with the request type in `routes/shared/evals.ts`, so
 * the invariant cannot hold at the route boundary and lapse at the wire.
 */
export type EvalRunProvenance =
  | {
      source?: "ui" | "api" | "schedule" | "github_check";
      benchmarkRunId?: never;
    }
  | { source: "benchmark"; benchmarkRunId: string };

export const startSuiteRunWithRecorder = async ({
  experiment,
  manualSkills,
  manualStartClient,
  convexClient,
  suiteId,
  notes,
  passCriteria,
  serverIds,
  replayedFromRunId,
  useCurrentSuiteConfig,
  rerunOfRunId,
  rerunScope,
  resumeFromRunId,
  mode,
  environmentOverride,
  githubCheckServerOverride,
  toolSnapshot,
  toolSnapshotDebug,
  iterationOverride,
  caseIds,
  scenarioSelection,
  benchmark,
  observedJourneySkills,
  journey,
  matchOptionsOverride,
  namedHostId,
  runGroupId,
  environmentId,
  runtimeVenue,
  localHarnessIds,
  evalServerSkillObservationId,
  suiteServerSkills,
  expectedEnvironmentRevision,
  expectedEnvironmentHostConfigId,
  expectedEnvironmentServerIds,
  source,
  benchmarkRunId,
  idempotencyKey,
  replayRunId,
  sourceHash,
  skillsOverride,
  toolDescriptionOverride,
  ephemeralEnvironment,
  importApprovals,
  accountsAtRun,
  evalAccountPlan,
  runAccounts,
  launcher,
  ciMetadata,
}: EvalRunProvenance & {
  convexClient: ConvexHttpClient;
  experiment?: RoundLaunch;
  manualSkills?: ManualSkills;
  manualStartClient?: ConvexHttpClient;
  suiteId: string;
  notes?: string;
  passCriteria?: {
    minimumPassRate: number;
  };
  serverIds?: string[];
  replayedFromRunId?: string;
  useCurrentSuiteConfig?: boolean;
  /**
   * Rerun only the cases of `rerunOfRunId` that did not pass. Sent with
   * `replayedFromRunId` set to the same run; the backend picks the cases and
   * refuses `RERUN_NOTHING_TO_RERUN` when none qualify. Forwarded only when
   * set, so ordinary launches send exactly the args they always sent.
   */
  rerunOfRunId?: string;
  rerunScope?: "failed_cases";
  /**
   * Resume a credit-stopped run: the backend narrows the new run to the source
   * run's unfinished cases, or refuses with a `RESUME_*` code. Forwarded only
   * when set, so ordinary launches send exactly the args they always sent.
   */
  resumeFromRunId?: string;
  /** Stored on the run; absent is live. Sent only when set, like `rerunScope`. */
  mode?: EvalRunMode;
  environmentOverride?: {
    servers: string[];
    serverBindings?: Array<{
      serverName: string;
      projectServerId?: string;
    }>;
    // Reproducible-env pin, forwarded from getRunReplayMetadata on a
    // current-config replay so the replay keeps the source run's frozen
    // computer environment (must be declared here or a reconstruction of this
    // object would silently drop it before Convex).
    computerEnvironmentId?: string;
  };
  /** Replace only the MCP servers for a GitHub check run. */
  githubCheckServerOverride?: Array<{
    serverName: string;
    projectServerId: string;
  }>;
  toolSnapshot?: ServerToolSnapshot;
  toolSnapshotDebug?: Record<string, unknown>;
  /**
   * Transient per-run iteration count (1-10). Overlays `runs` on every
   * snapshotted test case via the `startTestSuiteRun` mutation; persisted
   * `testCase.runs` is untouched.
   */
  iterationOverride?: number;
  /**
   * Run-only case subset. When set, the `startTestSuiteRun` mutation narrows
   * the run's snapshot to just these suite cases; precreate + the runner are
   * unchanged. Used by single-case runs from the public API / CLI.
   */
  caseIds?: string[];
  scenarioSelection?: ScriptedJourneySelection;
  benchmark?: BenchmarkLaunch;
  observedJourneySkills?: import("./benchmark-skill-scope.js").BenchmarkSkillScope;
  journey?: HostedJourneyLaunch;
  /**
   * One-off match-option override for this run only. Convex
   * `precreateIterationsForRun` resolves it on top of suite default +
   * case override into each iteration's `testCaseSnapshot.matchOptions`.
   */
  matchOptionsOverride?: import("@/shared/eval-matching").MatchOptionsDTO;
  /**
   * Scope this run to a single host attached to the suite. The Convex
   * mutation snapshots the host's current config and uses the snapshot's
   * server set as the run's environment. The runner is unchanged — it
   * just receives the host's servers like any other run.
   */
  namedHostId?: string;
  /**
   * Client-generated UUID shared by every per-host run when a multi-host
   * eval launch fans out. Persisted on `testSuiteRun.runGroupId` so the
   * UI can collapse sibling rows into a single group. Absent on
   * single-host launches.
   */
  runGroupId?: string;
  /**
   * Project-environment launch: the environment this run resolves and
   * pins. Threaded into `startTestSuiteRun` (which snapshots
   * `configSnapshot.environmentRef`). Must be declared here or a
   * reconstruction of the mutation args would silently drop it.
   */
  environmentId?: string;
  runtimeVenue?: "local" | "hosted";
  /**
   * The harnesses this runner will execute locally for this launch, checked
   * by the caller (`eligibleUnattendedLocalHarnesses`). Declared to the
   * backend as `local-harness:<id>` alongside `runtimeVenue: 'local'`, so the
   * venue it stamps is the venue this runner uses.
   */
  localHarnessIds?: readonly string[];
  evalServerSkillObservationId?: string;
  suiteServerSkills?: boolean;
  /**
   * The environment revision `prepareEvalRun` resolved (and captured the
   * tool snapshot against). The mutation compares it to the environment's
   * current revision BEFORE inserting any run row and rejects a mismatch
   * with structured conflict data — see `services/environments/resolve.ts`.
   */
  expectedEnvironmentRevision?: number;
  /**
   * The host config the environment resolved to. The revision alone does NOT
   * make a launch atomic: an environment pins a `hostId`, and the host can
   * rotate its config (`hosts:updateHost`) without touching the environment
   * row. Echoing it lets the mutation reject that drift (`ENV_HOST_DRIFT`).
   */
  expectedEnvironmentHostConfigId?: string;
  /**
   * The environment's effective (non-plugin + plugin-contributed) server set
   * at resolve time. Same reason as the host config: editing the pinned
   * standalone attachment changes what the environment resolves to at an
   * unchanged revision. Must be the STORED closed set, not the live-healed
   * projection — the backend re-derives the stored set to compare.
   */
  expectedEnvironmentServerIds?: string[];
  // `source` (and the `benchmarkRunId` that licenses the hidden one) come
  // from {@link EvalRunProvenance}, intersected above — the two are one fact,
  // and declaring them here as independent optionals is what let the bench
  // worker send the source without the id.
  /**
   * Forwarded to `startTestSuiteRun.idempotencyKey` so retried triggers
   * (scheduled-run claim retries) can never double-create a run. Absent on
   * interactive paths — the mutation's fingerprint window covers those.
   */
  idempotencyKey?: string;
  /**
   * The run `findSuiteRunByIdempotencyKey` returned for `idempotencyKey`, sent
   * by a launch that skipped its server preflight on that answer. The backend
   * then only replays that run, and refuses with IDEMPOTENCY_REPLAY_STALE,
   * creating nothing, when the key no longer names it.
   */
  replayRunId?: string;
  /**
   * SHA-256 hex of the suite-file bytes that launched this run. Forwarded to
   * Convex `startTestSuiteRun.sourceHash` so a file-owned run records the
   * exact bytes it ran.
   */
  sourceHash?: string;
  /**
   * The A/B "without skills" arm. `'exclude'` tells `startTestSuiteRun` to pin
   * NO skills from any channel and to mark the run `skillsExcluded`, so the
   * comparison arm is labelled rather than merely empty. See the wire schema
   * for the deliberate plugin-servers asymmetry.
   */
  skillsOverride?: "exclude";
  /**
   * The REWRITE arm of a description-experiment. `{ experimentId }` only —
   * the backend loads the experiment and copies its proposal onto
   * `configSnapshot.toolDescriptionOverride`. Must be declared here or a
   * reconstruction of the mutation args would silently drop it and launch
   * an ORIGINAL arm.
   */
  toolDescriptionOverride?: { experimentId: string };
  /**
   * Compose-and-run: accept a project-scoped, non-archived environment that
   * is not a suite member. Forwarded to `startTestSuiteRun`.
   */
  ephemeralEnvironment?: boolean;
  /**
   * Per-run approval of `approximated` imported cases, by hosted test-case id.
   *
   * Forwarded to `startTestSuiteRun.importApprovals`, which validates them
   * against the cases this run will actually execute, derives the approver
   * from the authenticated launcher, stamps the time, and freezes the
   * resulting decision into the run's own case snapshot. Nothing here is
   * persisted on the case: a later run needs a new approval.
   *
   * Must be declared here or a reconstruction of the mutation args would
   * silently drop it — and a dropped approval surfaces to the caller as the
   * backend refusing a run they did approve.
   */
  importApprovals?: Array<{ testCaseId: string; reason: string }>;
  /**
   * The accounts each server was authorized with, by id only. The backend
   * keeps the ids that belong to the person starting the run and names them
   * itself, so nothing sent here can put an email on the run.
   */
  accountsAtRun?: Array<{ serverId: string; connectionIds: string[] }>;
  evalAccountPlan?: EvalAccountPlan;
  runAccounts?: EvalAccountSelection[];
  /**
   * The run's DECLARED launcher, read off `x-mcpjam-launcher` at the `/v1`
   * boundary. A LABEL, not an authorization input: `source` is still stamped
   * by the route and the verified attribution is still what the audit reads.
   *
   * Must be declared here — like every other field in this list — because the
   * mutation args below are RECONSTRUCTED from these parameters, so anything
   * nobody destructures is something the backend never sees.
   */
  launcher?: RunLauncher;
  /**
   * The CI envelope this launch came from, mapped to the run row's own
   * spelling at the header boundary. Fills the Runs table's CI column and
   * makes `--baseline-sha` resolvable for a CLI run inside GitHub Actions.
   */
  ciMetadata?: RunCiMetadata;
}) => {
  let response: any;
  try {
    const discovery = {
      toolSnapshot: sanitizeForConvexTransport(toolSnapshot),
      toolSnapshotDebug: sanitizeForConvexTransport(toolSnapshotDebug),
    };
    if (observedJourneySkills && (!benchmark || !scenarioSelection || manualSkills || experiment ||
      environmentId !== observedJourneySkills.environmentId ||
      !isDeepStrictEqual(accountsAtRun, [{ serverId: observedJourneySkills.serverId, connectionIds: [] }])))
      throw missingJourneyIsolation();
    const mutationArgs = {
      suiteId,
      notes,
      passCriteria,
      replayedFromRunId,
      useCurrentSuiteConfig,
      ...(rerunOfRunId ? { rerunOfRunId } : {}),
      ...(rerunScope ? { rerunScope } : {}),
      ...(resumeFromRunId ? { resumeFromRunId } : {}),
      ...(mode ? { mode } : {}),
      ...(environmentOverride ? { environmentOverride } : {}),
      ...(githubCheckServerOverride ? { githubCheckServerOverride } : {}),
      ...discovery,
      iterationOverride,
      ...(caseIds && caseIds.length ? { caseIds } : {}),
      ...(benchmark && { benchmarkProof: signBenchmark(benchmark, {
        ...discovery,
        ...(observedJourneySkills && { skillScope: observedJourneySkills }),
      }), scenarioSelection }),
      ...(scenarioSelection && journey && {
        scenarioSelection,
        journeyHostedProof: signJourneyLaunch(journey, {
          suiteId, environmentId, caseIds, iterationOverride, scenarioSelection, idempotencyKey, matchOptionsOverride,
          expectedEnvironmentRevision, expectedEnvironmentHostConfigId, expectedEnvironmentServerIds,
        }),
      }),
      matchOptionsOverride,
      ...(namedHostId ? { namedHostId } : {}),
      ...(runGroupId ? { runGroupId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(runtimeVenue ? { runtimeVenue } : {}),
      ...(expectedEnvironmentRevision !== undefined
        ? { expectedEnvironmentRevision }
        : {}),
      ...(expectedEnvironmentHostConfigId !== undefined
        ? { expectedEnvironmentHostConfigId }
        : {}),
      ...(expectedEnvironmentServerIds !== undefined
        ? { expectedEnvironmentServerIds }
        : {}),
      ...(source ? { source } : {}),
      // The capability behind a hidden source. `startTestSuiteRun` refuses
      // `source: 'benchmark'` without it, so dropping it here would fail
      // every benchmark child at the mutation — after the claim was already
      // leased and the MCP session already opened.
      ...(benchmarkRunId ? { benchmarkRunId } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      // A keyed credit refusal comes back as a value carrying
      // `idempotentReplay`, which a thrown refusal cannot: the throw rolls
      // back the record that the key was refused before. Needs a backend
      // with mcpjam-backend#3209, which validates arguments strictly.
      ...(idempotencyKey ? { refusalAsValue: true } : {}),
      ...(replayRunId ? { replayRunId } : {}),
      ...(sourceHash ? { sourceHash } : {}),
      ...(skillsOverride ? { skillsOverride } : {}),
      ...(manualSkills ? { manualSkills } : {}),
      ...(evalServerSkillObservationId ? { evalServerSkillObservationId } : {}),
      ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
      ...(ephemeralEnvironment === true ? { ephemeralEnvironment: true } : {}),
      ...(importApprovals && importApprovals.length ? { importApprovals } : {}),
      ...(accountsAtRun?.length ? { accountsAtRun } : {}),
      ...(evalAccountPlan ? { evalAccountPlan } : {}),
      ...(runAccounts?.length ? { runAccounts } : {}),
      // Forwarded only when present. An older backend's `startTestSuiteRun`
      // validator does not know these args and rejects the whole call for an
      // unknown field, so sending `launcher: undefined` would break every
      // launch against a deployment that predates run provenance — including
      // self-hosted ones this Inspector talks to.
      ...(launcher ? { launcher } : {}),
      ...(ciMetadata ? { ciMetadata } : {}),
      runnerCapabilities: [
        ...runnerCapabilities(),
        ...(suiteServerSkills && hasServiceCredential() ? [EVAL_SERVER_SKILLS_CAPABILITY] : []),
        ...(runtimeVenue === "local" ? localHarnessCapabilities(localHarnessIds) : []),
      ],
    };
    // Journey and manual skill admission require the member's interactive
    // credential, even if the worker's delegated bearer has already renewed.
    const startClient = experiment?.admissionClient ?? benchmark?.admissionClient ?? journey?.admissionClient ??
      (manualSkills && manualStartClient ? manualStartClient : convexClient);
    const start = (args: Record<string, unknown>) =>
      retrySuiteStartOnConflict(() =>
        experiment
          ? startClient.mutation(makeFunctionReference<"mutation">("testSuites:startExperimentRun"), { launch: args, experiment: experiment.request })
          : startClient.mutation("testSuites:startTestSuiteRun" as any, args),
      );
    response = await start(mutationArgs).catch((error: unknown) => {
      // A backend that predates replayRunId rejects it outright. Starting
      // without it replays the key as before, minus the stale-run check.
      if (replayRunId && /extra field `?replayRunId/.test(String(error))) {
        const { replayRunId: _unsupported, ...older } = mutationArgs;
        return start(older);
      }
      // A backend that predates run accounts rejects the argument outright.
      // Every run carries it, so start without it there rather than fail
      // every launch; that backend has nowhere to keep it anyway.
      if (observedJourneySkills || experiment || evalAccountPlan || runAccounts?.length || !/extra field `?accountsAtRun/.test(String(error))) {
        throw error;
      }
      const { accountsAtRun: _unsupported, ...older } = mutationArgs;
      return start(older);
    });
    // The same payload the backend throws without `refusalAsValue`, so it
    // takes the same mapping below.
    if (response?.status === "refused") throw new ConvexError(response.data);
  } catch (error) {
    const journeyRefusal = journey && asJourneyRefusal(error);
    if (journeyRefusal) throw journeyRefusal;
    // The eval-iteration cap is checked fail-fast inside startTestSuiteRun
    // (before any run row is created), so an out-of-quota launch rejects here
    // with the billing ConvexError and NO pending run group is stranded.
    const capacity = asCapacityRouteError(error);
    if (capacity) throw capacity;
    const billing = asBillingRouteError(error);
    if (billing) {
      throw billing;
    }
    // The organization requires its own provider keys (or has no model for
    // a required role) and the backend refused the launch before creating
    // anything, listing every unavailable dependency in `problems`. The
    // organization's configuration, not an outage: its own answer, with the
    // code the client and the CLI key on.
    const aiRefusal = asAiRefusalRouteError(error);
    if (aiRefusal) {
      throw aiRefusal;
    }
    // An organization already over its spend budget is refused by the
    // allowance pre-check, before any run row exists.
    const feeRefusal = platformFeeRefusalError(error);
    if (feeRefusal) {
      throw feeRefusal;
    }
    // The environment resolves to no model — no override on it, none pinned on
    // its client — so the backend refused before creating anything. Remediable
    // and specific, so it gets its own 409 rather than surfacing as an opaque
    // Convex rejection. NOT gated on the drift echoes below: this refusal is a
    // property of the environment itself, not of a precondition we sent.
    const modelRequired = environmentModelRequiredError(error);
    if (modelRequired) {
      throw modelRequired;
    }
    // The environment changed between prepareEvalRun's resolution and the
    // run-start mutation — either its revision moved, or it resolved
    // differently at an unchanged revision (host config rotated / pinned
    // attachment edited). Either way no run row exists. Interactive callers
    // surface the readable 409; the scheduled worker's trigger/idempotency
    // path retries naturally.
    //
    // Gate on any echo being present, not just the revision: a launch that
    // sent only the drift echoes still needs its conflict translated.
    if (
      (expectedEnvironmentRevision !== undefined ||
        expectedEnvironmentHostConfigId !== undefined ||
        expectedEnvironmentServerIds !== undefined) &&
      isEnvironmentLaunchConflict(error)
    ) {
      throw environmentLaunchConflictError(error);
    }
    // The remaining structured refusals — a bad ephemeralEnvironment request,
    // a non-member or ambiguous environment, the resolver's cross-project /
    // archived / missing verdicts. Each aborts BEFORE any run row exists, and
    // each names something the caller can act on; rethrowing raw handed them
    // all to the generic handler as `500 "Server Error"`, which is what the
    // backend raising ConvexError instead of Error was meant to prevent.
    // Returns null for anything unrecognized, so a real fault stays a 500.
    const rejection = environmentLaunchRejectionError(error);
    if (rejection) {
      throw rejection;
    }
    // A rerun refused before anything was created: nothing to rerun, a source
    // still in flight, or a source from another suite.
    const rerunRefusal = rerunScope ? rerunRefusalError(error) : null;
    if (rerunRefusal) {
      throw rerunRefusal;
    }
    // A resume refused before anything was created: nothing unfinished to
    // resume, a source that is missing, still running, or a scope that cannot
    // be combined with resuming. Gated on `resumeFromRunId` so only a resume
    // launch reclassifies these codes.
    const resumeRefusal = resumeFromRunId ? resumeRefusalError(error) : null;
    if (resumeRefusal) {
      throw resumeRefusal;
    }
    // A mock whose sign-in the person must fix: which one, and what to fix.
    throw (
      launchServersChangedError(error) ??
      mockSignInRefusalError(error) ??
      codeEvaluatorRunRefusalError(error) ??
      error
    );
  }

  const origin = response?.experimentOrigin;
  let deduped: boolean | undefined = response?.deduped;
  if (experiment && (origin?.serverId !== experiment.serverId ||
      origin.version !== experiment.request.version || origin.kind !== experiment.request.kind ||
      !isDeepStrictEqual(origin.pair, experiment.request.pair) ||
      origin.aimKey !== experiment.request.aimKey || origin.summary !== experiment.request.summary ||
      !isDeepStrictEqual(origin.removals, experiment.request.removals) ||
      origin.mockServerId !== experiment.request.mockServerId ||
      origin.liveSkillsEnabled !== experiment.request.liveSkillsEnabled ||
      origin.mockVersion !== experiment.request.mockVersion || origin.requestKey !== experiment.request.requestKey ||
      origin.parentRunId !== experiment.request.parentRunId || origin.baselineRunId !== experiment.request.baselineRunId ||
      origin.climbId !== experiment.request.climbId)) {
    throw new Error("The writer did not confirm the pinned mock.");
  }
  const runId = response?.runId as string;
  const testCases = response?.testCases as Array<Record<string, any>>;

  if (!runId || !testCases) {
    throw new Error("Failed to start suite run");
  }

  const recorder = createSuiteRunRecorder({
    liveSkillsEnabled: manualSkills || observedJourneySkills ? true : experiment?.request.liveSkillsEnabled,
    recordClimbEvidence: Boolean(experiment),
    convexClient,
    suiteId,
    runId,
  });
  if (benchmark && scenarioSelection) recorder.benchmarkJourney = { ...benchmark, dispatchClient: convexClient };
  if (experiment) {
    // The first writer response can be lost before anything executes.
    // Registration elects a single executor even if a retry gets there first.
    const { number, ownsExecution, verifyCompletion, preflight } = await experiment.register(runId);
    if (typeof ownsExecution !== "boolean" || !Number.isInteger(number)) {
      throw new Error("Check the climb before retrying. The server did not confirm who will run the round.");
    }
    deduped = !ownsExecution;
    if (experiment.request.pair) recorder.armExecution = { ownsExecution, preflight };
    recorder.experiment = { ...experiment.request, serverId: origin.serverId, number,
      parentMockVersion: origin.parentMockVersion };
    if (ownsExecution && experiment.request.pair && experiment.request.mockVersion === 0) {
      const { verifyFresh } = experiment;
      const finalize = recorder.finalize.bind(recorder);
      recorder.finalize = async (args) => {
        if (args.status === "completed") {
          try {
            if (!verifyFresh || !verifyCompletion) throw new Error("Missing build verification.");
            await verifyFresh(verifyCompletion);
          } catch (error) {
            await finalize({ ...args, status: "failed", notes: "Could not confirm the registered build. Review the target before retrying." });
            throw error;
          }
        }
        return finalize(args);
      };
    }
    if (ownsExecution) {
      recorder.climbServerInstructionLabel = await readClimbServerInstructionLabel(
        convexClient,
        recorder.experiment,
      );
    }
  }
  if (benchmark?.preview && !deduped) {
    const finalize = recorder.finalize.bind(recorder);
    recorder.finalize = async (args) => {
      if (args.status === "completed") {
        try {
          if (!benchmark.verifyCompletion) throw missingJourneyIsolation();
          await benchmark.verifyCompletion();
        } catch (error) {
          await finalize({ ...args, status: "failed", notes: "Check the approved preview build and read-only tools before retrying." });
          throw error;
        }
      }
      return finalize(args);
    };
  }
  recorder.codeGrading = readFrozenCodeGrading(response?.configSnapshot);

  // Pre-create all iterations
  try {
    // ACTION, not the mutation: pre-creating reserves eval iterations, which
    // draws the org's single starter-pool row, and two suite runs starting
    // together used to roll the loser back whole. The action retries that
    // conflict server-side; the mutation it wraps still exists and is what
    // older inspector builds call.
    if (deduped !== true) {
      if (journey?.reference) {
        const reference = journeyReferenceSchema.safeParse(response.journeyReference);
        if (!reference.success || !isDeepStrictEqual(reference.data, journey.reference))
          throw missingJourneyIsolation();
      } else if (benchmark?.mock && !journey) {
        const scope = journeyMockRunSchema.safeParse(response.journeyMockRun);
        if (!scope.success || scope.data.version !== benchmark.mock.mockVersion) throw missingJourneyIsolation();
        benchmark.binding.run = scope.data;
        benchmark.binding.skillScope = observedJourneySkills;
      } else if (journey) {
        const scope = journeyMockRunSchema.safeParse(response.journeyMockRun);
        if (!scope.success || scope.data.version !== journey.mockVersion) throw missingJourneyIsolation();
        journey.binding.run = scope.data;
      }
      if (observedJourneySkills) {
        recorder.journeySkillTarget = liveSkillTarget(observedJourneySkills, response);
      } else if (manualSkills) {
        if (origin || experiment || !isDeepStrictEqual(response.manualSkills, manualSkills)) {
          throw new Error("The writer did not confirm the selected skill server.");
        }
        recorder.previewSkillTarget = { ...liveSkillTarget(manualSkills, response), manual: true };
      } else if (recorder.experiment?.liveSkillsEnabled) {
        recorder.previewSkillTarget = liveSkillTarget(recorder.experiment, response);
      }
      await convexClient.action("testSuites:startSuiteRunIterations" as any, {
        runId,
      });
      // Ordinary cells of a reviewed Benchmark have no Journey model driver.
      if (benchmark || recorder.armExecution?.ownsExecution)
        recorder.reviewedBenchmarkCell = true;
    }
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    // Defense in depth: the run-start pre-check normally rejects out-of-quota
    // launches before the run row exists, but a launch that races another to
    // exhaust the cap can still trip the reserve here. Preserve the billing
    // payload so the client renders the proper upgrade message. The eval_step
    // fee is charged here and not at run start, so an organization out of
    // credits is first refused at this step.
    const refusal =
      asBillingRouteError(error) ??
      asAiRefusalRouteError(error) ??
      platformFeeRefusalError(error);
    if (refusal) {
      // The organization's limits working as designed, so no Sentry page.
      logger.warn("[evals] Suite run iterations refused", {
        suiteId,
        runId,
        code: refusal.code,
        status: refusal.status,
        // `code` is FORBIDDEN for every 403 refusal; the backend code tells
        // them apart.
        reason: refusal.details?.reason ?? refusal.details?.code,
      });
    } else {
      logger.error("[evals] Failed to pre-create suite run iterations", error, {
        suiteId,
        runId,
      });
    }
    try {
      await convexClient.mutation(
        "testSuites:markSetupPendingIterationsFailed" as any,
        { runId, error: cause },
      );
    } catch (cleanupError) {
      logger.warn("[evals] Failed to mark setup iterations failed", {
        suiteId,
        runId,
        error:
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError),
      });
    }
    await recorder.finalize({
      status: "failed",
      notes: "Failed to prepare eval test attempts.",
    });
    // The run was already finalized failed above, so no pending group is left
    // behind.
    if (refusal) {
      throw refusal;
    }
    if ((manualSkills || recorder.experiment?.liveSkillsEnabled) && error instanceof WebRouteError) throw error;
    // `cause` is logged above and recorded on the run; the response carries
    // only the run id (MJ-020, MJ-021).
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Could not start eval because MCPJam failed to prepare the test attempts. Try again.",
      { runId },
    );
  }

  // Use the full environment Convex snapshotted into the run (derived
  // from suite.hostConfigId.serverIds when available, else the legacy
  // suite environment). `environment.servers` is a display/compat list;
  // serverBindings carries the stable id mapping resolveConfiguredServerIds
  // needs before calling getToolsForAiSdk. Falling back to the raw request
  // refs is only for older backend responses without configSnapshot.
  const snapshotEnvironment = isSuiteRunEnvironmentSnapshot(
    (response?.configSnapshot as any)?.environment,
  )
    ? ((response?.configSnapshot as any)
        .environment as SuiteRunEnvironmentSnapshot)
    : { servers: serverIds ?? [] };

  // Resolve suite default predicates once so per-case envelopes can be
  // collapsed to a flat list for the runner. Prefer the configSnapshot when
  // present (mirrors how Convex freezes other suite defaults onto the run);
  // an intentionally empty snapshot (`[]`) means "this run was frozen with
  // no suite defaults" and must NOT fall back to the live suite, otherwise
  // suite defaults added after run-precreate retroactively gate frozen
  // cases. Only the absent-or-non-array case falls back to a live query.
  const snapshotDefaults = (response?.configSnapshot as any)?.defaultPredicates;
  let suiteDefaultPredicates:
    | import("@/shared/eval-matching").Predicate[]
    | undefined;
  if (Array.isArray(snapshotDefaults)) {
    suiteDefaultPredicates =
      snapshotDefaults.length > 0
        ? (snapshotDefaults as import("@/shared/eval-matching").Predicate[])
        : undefined;
  } else {
    try {
      const suite = await convexClient.query("testSuites:getTestSuite" as any, {
        suiteId,
      });
      const defaults = (suite as { defaultPredicates?: unknown } | undefined)
        ?.defaultPredicates;
      suiteDefaultPredicates =
        Array.isArray(defaults) && defaults.length > 0
          ? (defaults as import("@/shared/eval-matching").Predicate[])
          : undefined;
    } catch {
      suiteDefaultPredicates = undefined;
    }
  }

  const resolvePredicatesForCase = (
    tc: Record<string, any>,
  ): import("@/shared/eval-matching").Predicate[] | undefined =>
    resolveCaseSuccessPredicates({
      suiteDefaults: suiteDefaultPredicates,
      suppressedSuiteStandardCheckIds: tc.suppressedSuiteStandardCheckIds,
      envelope: tc.predicates as
        | import("@/shared/eval-matching").CasePredicates
        | undefined,
      legacyCase: tc.successPredicates as
        | import("@/shared/eval-matching").Predicate[]
        | undefined,
    });

  // Build config from test cases for backward compatibility
  const config = {
    tests: testCases.flatMap((tc: any) => {
      const savedDecisions = {
        ...(response.useResolvedMatchOptions === true && {
          useResolvedMatchOptions: true,
        }),
        ...(tc.acceptancePolicy && { acceptancePolicy: tc.acceptancePolicy }),
        ...(tc.inputAnswers !== undefined && {
          inputAnswers: inputAnswersSchema.parse(tc.inputAnswers),
        }),
        // Validated by the approval driver, so a bad rule fails only its
        // case's iterations rather than the whole run.
        ...(tc.toolApprovals !== undefined && { toolApprovals: tc.toolApprovals }),
      };
      const successPredicates = resolvePredicatesForCase(tc);
      // Model-free step cases have no persisted models. Emit one sentinel row so
      // the runner executes and pairs the pre-created iteration by testCaseId.
      if (isModelFree(tc.steps)) {
        return [
          {
            title: tc.title,
            query: tc.query ?? "",
            model: "widget-probe",
            provider: "none",
            runs: tc.runs || 1,
            expectedToolCalls: [],
            isNegativeTest: tc.isNegativeTest,
            expectedOutput: tc.expectedOutput,
            steps: tc.steps,
            ...savedDecisions,
            advancedConfig: tc.advancedConfig,
            matchOptions: tc.matchOptions,
            successPredicates,
            ...(typeof tc.intent === "string" ? { intent: tc.intent } : {}),
            testCaseId: tc._id ?? tc.testCaseId,
          },
        ];
      }
      if (Array.isArray(tc.models) && tc.models.length > 0) {
        return tc.models.map((model: any) => {
          // Saved selection behind this entry; a STORED legacy one means
          // "own key only"; invalid or absent ⇒ an unlabelled row (today's
          // hosted-first read).
          const selection = readStoredModelSelection(model.selection);
          const legacySelection = selection
            ? undefined
            : readStoredLegacySelection(model.selection);
          return {
            title: tc.title,
            query: tc.query,
            // Read defensively: a store-once backend computes `model`, but the
            // selection is the stored copy.
            model: model.model ?? selection?.modelId ?? legacySelection?.modelId,
            provider: model.provider ?? legacySelection?.provider,
            ...(selection ? { selection } : {}),
            ...(legacySelection ? { legacySelection } : {}),
            runs: tc.runs || 1,
            expectedToolCalls: tc.expectedToolCalls || [],
            isNegativeTest: tc.isNegativeTest,
            expectedOutput: tc.expectedOutput,
            steps: tc.steps,
            ...savedDecisions,
            advancedConfig: tc.advancedConfig,
            matchOptions: tc.matchOptions,
            successPredicates,
            ...(typeof tc.intent === "string" ? { intent: tc.intent } : {}),
            testCaseId: tc._id,
          };
        });
      }

      if (tc.model && tc.provider) {
        return [
          {
            title: tc.title,
            query: tc.query,
            model: tc.model,
            provider: tc.provider,
            runs: tc.runs || 1,
            expectedToolCalls: tc.expectedToolCalls || [],
            isNegativeTest: tc.isNegativeTest,
            expectedOutput: tc.expectedOutput,
            steps: tc.steps,
            ...savedDecisions,
            advancedConfig: tc.advancedConfig,
            matchOptions: tc.matchOptions,
            successPredicates,
            ...(typeof tc.intent === "string" ? { intent: tc.intent } : {}),
            testCaseId: tc.testCaseId ?? tc._id,
          },
        ];
      }

      return [];
    }),
    environment: snapshotEnvironment,
  };

  return {
    runId,
    suiteId,
    config,
    recorder,
    evalServerSkills: response?.evalServerSkills as unknown,
    /**
     * The run's FROZEN execution budgets, exactly as the launch resolved them
     * against the suite's authored values and the org's ceilings.
     *
     * Read off the RESPONSE rather than re-read from the suite, and that is
     * the whole point: re-reading would let an edit mid-run change what the
     * run may spend, and two iterations of one run could end up bounded
     * differently. The launch decided; this only carries the decision.
     *
     * Absent from a backend that predates the field, which the runner reads as
     * "resolve the platform defaults" — the same code path, differing only in
     * which rung each field came from.
     */
    // The backend returns the frozen venue for both fresh and deduped runs.
    // Never infer it from the new request on an idempotent retry.
    harnessRuntimeVenue: (response?.configSnapshot?.executionVenue === "local" ? "local" : "hosted") as "local" | "hosted",
    executionBudgets: ((response?.configSnapshot as Record<string, unknown>)
      ?.executionBudgets ?? response?.executionBudgets) as
      | ResolvedExecutionBudgets
      | undefined,
    githubCredentialPolicy: response?.githubCredentialPolicy as
      | "no_customer_credentials"
      | "suite_credentials"
      | undefined,
    /**
     * Another request owns execution. For experiment rounds, registration
     * determines that ownership independently of run creation.
     *
     * Absent from a backend that predates the field, which callers must read
     * as "unknown", NOT as "fresh": treating an old backend's silence as a
     * launch is exactly the assumption that had retries re-running a finished
     * suite. Skew therefore keeps the old behaviour rather than gaining the
     * new refusal.
     */
    deduped,
    /**
     * The mode the run row records. A replay that names no mode keeps its
     * source run's, so this can differ from the request, and the runner must
     * execute this one: a live execution of a run stored as frozen would join
     * the frozen baseline chain. An older backend returns none and stored the
     * requested mode.
     */
    mode: (response?.mode === "frozen" || response?.mode === "live"
      ? response.mode
      : mode) as EvalRunMode | undefined,
    /** The run's status as the platform holds it — `completed` on a replay of
     *  a finished run, not the `running` a launch would report. */
    status: response?.status as string | undefined,
    environmentRef: (response?.configSnapshot as any)?.environmentRef as
      | { environmentId: string }
      | undefined,
    hostConfig: response?.hostConfig as
      | Record<string, unknown>
      | null
      | undefined,
    /**
     * `configSnapshot.environmentPluginVersions` (BE-5) — identity +
     * `bundleHash` of every plugin version this run pinned, in pin order.
     *
     * Surfaced from the RUN row rather than re-read from the environment
     * resolution that preceded it. The two agree by construction (the mutation
     * rejects any drift between them via the `expectedEnvironment*` echoes),
     * but only one of them is the run's own immutable record, and provenance
     * that is displayed and reported should come from the record. Absent on a
     * legacy run, a plugin-free environment, or an older backend.
     */
    pluginVersions: (response?.configSnapshot as any)
      ?.environmentPluginVersions as RunPinnedPluginVersion[] | undefined,
    /**
     * The run's FROZEN grading-engine position, straight off its own snapshot.
     *
     * Read from the RUN row rather than re-resolved from the suite or a flag,
     * for the same reason `pluginVersions` is: the run's immutable record is
     * what every other reader (the judge second pass, all three backend write
     * boundaries) consults, and a runner that resolved its own position could
     * grade the first pass under a mode the rest of the pipeline disagrees
     * with. Absent on a legacy run, an `off` run, or an older backend — all of
     * which mean the same thing here.
     */
    gradingEngine: (response?.configSnapshot as any)?.gradingEngine as
      | { mode?: unknown }
      | undefined,
    /**
     * The run's FROZEN description-experiment marker, straight off its own
     * snapshot. The runner applies `{ [toolName]: description }` and stamps
     * `metadata.descriptionExperiment` from this — never from the launch
     * body's experimentId alone, which does not carry the proposal text.
     */
    toolDescriptionOverride: (response?.configSnapshot as any)
      ?.toolDescriptionOverride as
      | {
          experimentId?: string;
          toolName?: string;
          description?: string;
          proposalHash?: string;
        }
      | undefined,
  };
};
