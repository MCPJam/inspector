import { startupDeadline, withinStartup } from "../utils/harness/first-prompt.js";
import { ServerNotConnected } from "../utils/harness/client-readiness.js";
import { executeStepsWithClientControls } from "./evals/shared-client-eval";
import { projectSecretsFor } from "./evals/agent-step/secrets";
import { convexRunBackend, type EvalRunBackend } from "./evals/run-backend";
import { recordingOutcome } from "./evals/recording-outcome";
import { trackIterationCalls } from "./evals/cancelled-turn-calls";
import { createRunLiveness, type RunLiveness } from "./evals/run-liveness";
import { serverRefusalText } from "../utils/listing-refusal.js";
import { abortableSleep, settleWithin } from "../utils/run-supervisor/backoff.js";
import { credentialFailureMessage } from "../routes/web/errors.js";
import {
  collectDeclaredGradingFiles,
  finishIterationPhases,
  finishLocalIterationPhases,
  iterationPhaseContext,
  iterationSetupFailed,
  runIterationCleanupInto,
  runIterationSetupOrThrow,
} from "./evals/sandbox-phases/iteration-hooks.js";
import { buildGradingInput } from "./evals/sandbox-phases/grading-input.js";
import { hasIterationPhases, localRunUnsupportedCodeGrading } from "./evals/sandbox-phases/frozen-config.js";
import {
  runPhaseContext,
  runRunCleanupOnce,
  runRunSetupOrThrow,
  type RunPhaseContext,
} from "./evals/sandbox-phases/run-phases.js";
import { assertNativeDiscovery } from "../utils/harness/native-discovery.js";
import { mergeViewToolEvidence } from "./evals/view-tool-evidence.js";
import { evalWidgetServerCall } from "./evals/view-tool-policy.js";
import { evalToolCallTimeoutForServer } from "@/shared/eval-tool-call-timeout";
import { shouldDeliverModelContext } from "@/shared/context-delivery";
import {
  MCP_RESOURCE_TOOL_NAMES,
  modelResourcesPolicyFromMcpProfile,
} from "@/shared/mcp-resource-tools";
import { buildHostConnectionPins } from "./host-connection-pins";
import { WEB_CALL_TIMEOUT_MS } from "@/shared/hosted-web-timeouts";
import {
  InvalidClientProfileError,
  resolveBrowserHostCapabilities,
  resolveBrowserWidgetSettings,
} from "../utils/browser-host-capabilities";
import { projectWorkspaceTranscript, workspacePresentationHostConfig } from "../../shared/unattended-workspace";
import { resolveEvalRunAttachments } from "../utils/computers/control-plane-client.js";
import { shouldUseLocalHarness, withLocalHarnessSlot, prepareLocalHarnessRun, assertLocalHarnessCapabilities, localHarnessIdOf } from "../utils/harness/local/run-resources.js";
import { localHarnessCapabilities, runnerCapabilities } from "./evals/runner-capabilities.js";
import type { LocalHarnessExecutionTarget } from "../utils/harness/local/local-turn.js";
import { ConvexError } from "convex/values";
import { assertOrgModelAllowed } from "@mcpjam/sdk/model-factory";
import { buildGuardedOrgModel } from "../utils/guarded-org-model.js";
import { modelWorkloadFor } from "../utils/model-workload.js";
import { resolvePairedPin } from "./evals/paired-pin";
import { listBaseServers, managerServerLabel } from "../utils/mcp-connections.js";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";
import {
  isSpendLimitCode,
  runStopRefusal,
} from "../../shared/credit-exhaustion.js";
import type { CreditRecovery } from "@mcpjam/sdk/contract";
import { creditStopNote } from "./evals/credit-stop.js";
import { NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE } from "../../shared/native-harness-trial.js";
import { providerErrorDetails } from "./evals/provider-error-details.js";
import { redactSecretShapes } from "../../shared/secret-shape-redaction.js";
import { EVAL_SANDBOX_CAPACITY_POLICY } from "../utils/run-supervisor/capacity-retry.js";
import type { TimeoutMetadata } from "../utils/run-supervisor/deadline.js";
import { isCredentialFreeGithubExecution } from "./github-checks/credential-policy.js";
import {
  peekPageToolsForChatTurn,
  pageToolsSnapshotFrom,
} from "./browserd/page-tools-peek.js";
import { HOSTED_MODE, traceContextEnabled, webmcpPageToolsMode } from "../config.js";
import {
  planEvalToolTraceContext,
  type ToolTraceContextPlan,
} from "./trace-context/tool-trace-context.js";
import { BROWSER_BUILT_IN_TOOL_ID } from "@/shared/client-fulfilled-tools";
import { appliedToolApproval } from "@/shared/tool-approval";
import { type LanguageModel, type ModelMessage } from "ai";
import {
  extractToolCallsExcludingPolicyBlocks,
  extractToolCallsFromConversation,
  mergeToolCalls,
} from "../../shared/eval-tool-call-projection";
import {
  accountRoutingFromTools,
  routeToolCalls,
  type AccountRouting,
} from "./evals/account-routing.js";
import {
  copyUsageTotals,
  evaluateMultiTurnResults,
  type EvaluationResult,
  type MultiTurnEvaluationResult,
  type UsageTotals,
} from "./evals/types";
import { journeyPrompts, journeyVerdictTurns } from "./evals/journey-recording";
import { journeySkillSession, reviewedJourneyProject } from "./evals/benchmark-driver.js";
import { hasRequiredToolChecks } from "./evals/pinned-call-grading";
import { buildEvalIterationVerdict } from "./evals/iteration-verdict";
import {
  assessAgentActivity,
  countModelInvocations,
} from "./evals/agent-activity.js";
import { parseBrowserToolPolicy } from "./evals/browser-tool-policy.js";
import {
  collectToolAnnotations,
  collectToolDeclarations,
  declarationsToToolInventory,
  toTranscriptToolInventory,
} from "./evals/transcript-evidence";
import { browserApprovalDeliveryFor } from "./evals/browser-tool-policy.js";
import { evalBoxFilesystemIsReachable } from "./evals/eval-box-access";
import {
  needsEphemeralEvalSandbox,
  singleCaseHarnessBoxRefusal,
} from "./evals/needs-ephemeral-sandbox";
import { createStepExecutionState, executeSteps } from "./evals/step-executor";
import { webTurnStepsFor } from "./evals/web-turn-steps";
import { createWebTurnVideos } from "./evals/web-turn-video";
import { vendorVideoMeta } from "./evals/vendor-video-meta";
import type { ScreenVideo } from "../utils/harness/real-ui/screen-recording";
import { classifyEvalInfraError } from "./evals/infra-error-classification";
import type { EvalInfraError } from "@/shared/eval-infra-error";
import { UNCERTAIN_WRITES_KEY, type UncertainWrite } from "@/shared/eval-uncertain-writes";
import {
  byokEndpointOwnership,
  httpStatusOrUndefined,
  type InfraFailureEvidence,
  type ModelEndpointOwnership,
} from "../utils/infra-failure-evidence.js";
import {
  HarnessInfraSetupError,
  harnessFailureEvidenceOf,
} from "../utils/harness/harness-provider-error.js";
import {
  buildLocalStepHandlers,
  buildHostedStepHandlers,
} from "./evals/step-handlers";
import { buildHostedEvalSinks } from "./evals/hosted-eval-sinks";
import {
  scoreMatchOptionsFor,
  withCaseArgumentMatching,
} from "./evals/tool-assertion-matching";
import {
  buildStepResultRecords,
  buildStepScriptedCheckFailures,
  resolveTurnCheckResultsFromStepExecution,
} from "./evals/step-verdict-adapters";

import {
  applyVisibilityPolicyAndCountSignals,
  type HarnessMcpAtTurn,
  type HostExecutionPolicy,
  type ModelVisibleMcpToolResults,
  type ToolExposureSignals,
} from "@mcpjam/sdk/host-config/internal";
import {
  harnessOfHostConfig,
  isModelFreeCase,
} from "./evals/harness-admission.js";
import { isWebClientRuntimeId } from "@/shared/web-clients";
import {
  WEB_CLIENT_RUN_UNREAD,
  webClientRunOfEvalRun,
  type WebClientRunContext,
} from "./web-clients/web-client-run.js";
import {
  readTasksPolicy,
  type MCPClientManager,
  type ToolTaskSeamOptions,
} from "@mcpjam/sdk";
import { resolveToolTaskSeam } from "../utils/task-seam.js";
import {
  inputAnswerResolverOf,
  openInputAnswerConnection,
  withInputAnswerResolverScope,
} from "./evals/input-answers.js";
import type { EvalRunMode, InputAnswer } from "@mcpjam/sdk/contract";
import { assertFrozenRunnable, freezeEvalCase, frozenSkippedStepResults, FrozenRunRefusalError, type FrozenRunPlan } from "./evals/frozen-run";
import { mcpToolOptionsFor } from "../utils/mcp-tool-options.js";
import {
  createLlmModel,
  type BaseUrls,
  type CustomProviderConfig,
} from "../utils/chat-helpers";
import { resolveExecutionContext } from "../utils/host-execution-context";
import { resolveHostTools } from "../utils/built-in-tools/registry.js";
import {
  builtInMcpResourceToolNames,
  mcpResourceToolsEnabledFor,
} from "../utils/built-in-tools/mcp-resource-tools.js";
import { resolveWebAuthorizedHarnessStrategy } from "../utils/harness/harness-proxy-strategy.js";
import {
  buildEvalBashTool,
  EVAL_BASH_TOOL_NAME,
} from "../utils/built-in-tools/sandbox-bash.js";
import {
  provisionEvalSandbox,
  releaseEvalSandbox,
} from "../utils/computers/control-plane-client.js";
import {
  acquireHarnessBox,
  harnessBoxUnavailableReason,
  type HarnessBox,
} from "../utils/harness/harness-box.js";
import { hostedBrowserAdvertisable } from "../utils/computers/runtime-config.js";
import {
  collectHostedRecordingThenRelease,
  forgetHostedRecording,
  type HostedRecording,
} from "./browserd/hosted-recording.js";
import { seedEvalCaseAttachments } from "../utils/computers/eval-attachments-seed.js";
import { logger } from "../utils/logger";
import { isUserServerHopFault } from "../utils/route-error-report.js";
import { admitNativeEvalIteration } from "./evals/native-iteration-admission.js";
import { headlessLocalHarness } from "../utils/harness/local/headless.js";
import { getHarnessAdapter, isHarnessId } from "../utils/harness/registry.js";
import {
  describeError,
  platformExecutionBudgetCeilings,
  platformExecutionBudgetDefaults,
  resolveExecutionBudgets,
  type ResolvedExecutionBudgets,
} from "@mcpjam/sdk";
import {
  deadlineClockOf,
  withDeadline,
} from "../utils/run-supervisor/deadline.js";
import { captureMcpAppWidgetSnapshots } from "../utils/mcp-app-widget-capture";
import { evalSnapshotUploadTarget } from "../utils/snapshot-upload-target";
import {
  buildLlmRuntimeConfigFromOrgConfig,
  deriveOrgProviderKey,
  isLocalRuntimeEligible,
  matchOrgProviderForModelId,
  orgRequiresOwnKeys,
  resolveOrgProviderRuntimeForTarget,
  type ResolveOrgModelConfigTarget,
  type ResolvedOrgModelConfig,
} from "../utils/org-model-config";
import { providerForModelId } from "@/shared/model-provider";
import { customModelWithProtocol } from "../utils/custom-model-tools.js";
import { admitEachLocalOrgAttempt } from "../utils/local-org-attempt-admission.js";
import {
  getCanonicalModelId,
  getModelById,
  hostedProviderFromCanonicalId,
  type ModelDefinition,
  type ModelProvider,
} from "@/shared/types";
import type {
  LegacyModelSelection,
  ModelCallCostEvidence,
  ModelSelection,
} from "@mcpjam/sdk";
import {
  decideTurnRail,
  routingSelectionForModel,
  withSelectionRouting,
} from "../utils/selection-rail.js";
import {
  azureDeploymentRefusal,
  backendModelSelection,
  isOrgConfigurationRefusal,
  ModelResolutionRefusalError,
  ORG_KEYS_REQUIRED_REASON,
  policyIneligibleRefusal,
  resolveLocalModelSelection,
} from "../utils/model-resolution-local.js";
import { connectionPolicyEligibility } from "@/shared/org-ai-key-policy";
import { hasAzureConnection } from "@/shared/azure-deployment";
import {
  resolveEffectiveModelSettings,
  type DirectProviderOptions,
  type EffectiveModelSettings,
  type ModelSettingsRoute,
} from "../utils/model-selection-settings.js";
import { buildLocalExecutionRecord } from "../utils/local-execution-record.js";
import { postLocalUsage } from "../utils/org-model-stream-handler.js";
import type { LocalModelCallSettled } from "./evals/drive-local-eval-turn.js";
import type { ClimbServerInstructionLabel } from "./evals/climb-server-instruction-label.js";
import {
  extractToolErrors,
  hasSkillTools,
  mergeToolCallsByPromptIndex,
  summarizeRenderObservations,
  widgetToolCallsByPromptIndex,
  SKILL_TOOL_NAMES,
  type PredicateResult,
  type ToolErrorRecord,
} from "@/shared/eval-matching";
import {
  META_TOOL_NAMES,
  resolveActiveToolNames,
  type ProgressiveToolPlan,
  type ToolDiscoveryState,
} from "@mcpjam/sdk";
import type { ConvexHttpClient } from "convex/browser";
import { ErrorCode, WebRouteError } from "../routes/web/errors";
import {
  createSuiteRunRecorder,
  type SuiteRunRecorder,
} from "./evals/recorder";
import { findPrecreatedIterationByCase } from "./evals/precreated-iteration";
import { finalizeAiSdkTraceOnFailure } from "./evals/eval-trace-capture";
import type {
  EvalTraceBlobV1,
  EvalTraceSpan,
  PromptTraceSummary,
  RunnerWidgetRenderObservation,
} from "@/shared/eval-trace";
import {
  deriveLegacyPromptFields,
  isAgentStep,
  isPinnedOnly,
  isPinnedTurn,
  turnsNeedModel,
  resolveCasePromptTurns,
  resolvePromptTurnsWithLegacyProbe,
  stripPromptTurnsFromAdvancedConfig,
  type PinnedToolCall,
  type PromptTurn,
} from "@/shared/steps";
import {
  normalizeSteps,
  promptTurnsToSteps,
  type TestStep,
} from "@/shared/steps";
import { withHostContextSystemPrompt } from "@/shared/host-context-prompt";
import { normalizeToolChoice, type EvalToolChoice } from "@/shared/tool-choice";
import { failsOnToolError } from "@/shared/tool-error-policy";
import {
  prepareChatV2,
  type PrepareChatV2Result,
} from "../utils/chat-v2-orchestration.js";
import {
  localTraceMessages,
  type LocalEvalTurnAcc,
  type LocalEvalTurnSinks,
} from "./evals/drive-local-eval-turn.js";
import { sanitizeForConvexTransport } from "./evals/convex-sanitize.js";
import { emitPinnedTurnSse } from "./evals/pinned-turn-sse.js";
import { failCommittedQuickRun } from "./evals/quick-run-environment.js";
import { type PinnedTurnSsePayload } from "./evals/pinned-turn-sse.js";
import { previewSkillCapture } from "./evals/experiment-skill-evidence.js";
import { recordClimbToolObservation } from "./evals/climb-tool-observation.js";
import { LiveSkillStartError } from "./evals/live-skill-start.js";
import { iterationTurnSkills } from "./evals/pinned-skill-source.js";
import { reportBoxSkillsDelivered } from "./environments/skills-delivered-event.js";
import type { PinnedSkillSource } from "./environments/turn-skills.js";
import {
  buildIterationFinishParams,
  buildStageMetadata,
} from "./evals/finalize-iteration.js";
import type { GradingEngineMode } from "./evals/grading-mode.js";
import type {
  StageAuthoredCase,
  StageSetupSignals,
  EvalSuiteFileToolPolicy,
  FrictionResultEntry,
} from "@mcpjam/sdk/contract";
import {
  buildHarnessToolPolicySnapshots,
  benchmarkEnforcementPolicy,
  createToolPolicyGate,
  toolAnnotationsKey,
  UnmatchedToolPolicyNameError,
  validateToolPolicyNames,
  type ToolAnnotationsLookup,
  type ToolPolicyGate,
  type SideEffectGate,
} from "./evals/tool-policy-gate.js";
import type { BenchmarkWriteGuard } from "./evals/artifact-ledger.js";
import { deferredViewToolPolicyNames } from "./evals/view-tool-policy-name.js";
import { buildStageAuthoredCase } from "./evals/stage-inputs.js";
import { resolveEvalCaseModelDefinition } from "./evals/harness-admission.js";
import { evalPluginForms } from "./evals/eval-plugin-forms.js";
import { resolveBrowserSecrets } from "../utils/secrets/browser-secrets.js";
import { markRuntimeSecretsDelivered } from "../utils/harness/runtime-secrets.js";
import type { ServerToolSnapshot } from "../utils/export-helpers.js";
import {
  createRunSetupObserver,
  type RunSetupObserver,
  type SetupPhase,
  type SetupFailureDetail,
} from "./evals/run-setup-signals.js";
import { setupSpanFields } from "./evals/tool-span-fields.js";
import { connectionChallengeFor } from "./connection-failure-context.js";
import {
  dispatchEvalIterationFinalize,
  finalizeWithBrowserArtifacts,
  type EvalIterationFinishParams,
} from "./browser-artifact-finalize.js";
import {
  createBrowserSessionContext,
  type BrowserSessionContext,
} from "./browser-session-context.js";
import type {
  EvalStreamEvent,
  EvalStreamToolCall,
} from "@/shared/eval-stream-events";
import {
  bearerForCleanup,
  bearerNow,
  bearerTurnAuthorization,
  isBearerRefusal,
  type RunBearer,
} from "../utils/run-bearer.js";
import type { RunAssistantTurnAuthContext } from "../utils/assistant-turn.js";

import {
  createConcurrencyLimiter,
  MAX_CONCURRENT_RENDER_CHECKS,
  sandboxCaseLimiter,
} from "./evals/run-concurrency.js";
import { iterationConcurrencyFor, runIterationPool } from "./evals/iteration-pool.js";
import { joinCaseJob, startRunDeadline } from "./evals/case-jobs.js";
import { admitSandbox, caseAdmission, CAPACITY_TIMEOUT, CASE_WAIT_MS, type SandboxWait } from "./evals/sandbox-admission.js";

export { createConcurrencyLimiter } from "./evals/run-concurrency.js";

/**
 * Narrow the run-level benchmark write guard to ONE case's iteration.
 *
 * The prefix an artifact must carry is per-ITERATION, so a list-style case
 * cannot observe its own sibling iterations' artifacts and grade a leak that is
 * ours. The ledger is deliberately NOT narrowed: it belongs to the run, because
 * the cleanup that reads it does.
 *
 * A case with no id cannot be matched to a manifest at all, which under
 * `requireManifest` is refused rather than run — an unidentifiable write case
 * is exactly the one whose blast radius nobody can state.
 */
function resolveSideEffectGate(
  guard: BenchmarkWriteGuard,
  caseId: string | undefined,
  iteration: number,
): SideEffectGate {
  return {
    sideEffects: caseId ? guard.sideEffectsByCaseId[caseId] : undefined,
    benchmarkRunId: guard.benchmarkRunId,
    ...(caseId ? { caseId } : {}),
    iteration,
    ledger: guard.ledger,
    requireManifest: guard.requireManifest === true,
  };
}

/**
 * The execution-layer gate for one iteration, or `null` when nothing restrains
 * it.
 *
 * ── A WRITE GUARD FORCES A GATE ON ITS OWN ────────────────────────────────
 *
 * `toolPolicy` is SUITE-authored; `benchmarkWriteGuard` comes from the
 * benchmark claim. They are unrelated fields, and a benchmark write cell
 * normally arrives with the second and not the first — nothing in the claim
 * supplies a `toolPolicy`. Building the gate as `toolPolicy ? … : null`
 * therefore left benchmark write cells with NO gate: no allowed-tool check, no
 * argument or prefix validation, no mutation-target check, and no id
 * harvesting, which also meant nothing to clean up afterwards. The entire
 * write-safety story was switched off by the absence of an unrelated optional
 * field.
 *
 * Extracted and exported so that stays true: this is the one decision that
 * says whether anything at all bounds what a benchmark case writes to somebody
 * else's server, and it is worth being able to assert on directly.
 */
export function resolveEnforcementGate(args: {
  toolPolicy?: EvalSuiteFileToolPolicy;
  benchmarkWriteGuard?: BenchmarkWriteGuard;
  testCaseId?: string;
  runIndex: number;
  annotations: ToolAnnotationsLookup;
  warnings?: ReadonlyArray<string>;
}): ToolPolicyGate | null {
  const sideEffectGate = args.benchmarkWriteGuard
    ? resolveSideEffectGate(
        args.benchmarkWriteGuard,
        args.testCaseId,
        args.runIndex,
      )
    : undefined;
  // The suite's own policy wins when it has one — an author who wrote
  // `readOnly` meant it, and the manifest is an additional bound rather than a
  // replacement. With no suite policy, the guard supplies the baseline.
  const policy =
    args.toolPolicy ??
    (sideEffectGate ? benchmarkEnforcementPolicy(sideEffectGate) : undefined);
  if (!policy) return null;
  return createToolPolicyGate({
    policy,
    annotations: args.annotations,
    ...(args.warnings ? { warnings: args.warnings } : {}),
    ...(sideEffectGate ? { sideEffectGate } : {}),
  });
}

export type EvalTestCase = {
  useResolvedMatchOptions?: boolean;
  acceptancePolicy?: import("@mcpjam/sdk/contract").CaseAcceptancePolicy;
  title: string;
  query: string;
  runs: number;
  /** V2 case override; absent means the suite default. */
  repetitions?: number;
  /** V2 case threshold fraction; absent means the suite default. */
  passThreshold?: number;
  model: string;
  provider: string;
  /**
   * The saved selection behind `model` (the case's `models[].selection`), when
   * the case was saved with one. Present ⇒ it decides the rail: an explicit
   * `org` / `local` selection never matches the hosted catalog first, and a
   * connection that cannot be reached refuses the case (`credential_missing`)
   * instead of running on another credential. Absent ⇒ legacy: `model` is
   * read hosted-first, exactly as before. Always validated before it gets
   * here (`readStoredModelSelection`).
   */
  selection?: ModelSelection;
  /**
   * A STORED legacy selection behind `model` (`{ source: "legacy" }`, written
   * by a save of a bare id outside the hosted catalog, or by the backfill):
   * "own key only". Read only when `selection` is absent. The case runs on the
   * own-key path (org BYOK, else the request's keys) and NEVER on MCPJam
   * credits, however the id looks. Absent with `selection` absent ⇒ an
   * unlabelled row: today's hosted-first read, unchanged.
   */
  legacySelection?: LegacyModelSelection;
  expectedToolCalls: Array<{
    toolName: string;
    arguments: Record<string, any>;
  }>;
  isNegativeTest?: boolean; // When true, test passes if NO tools are called
  expectedOutput?: string;
  /** Authored analytics grouping label, frozen into each iteration snapshot. */
  intent?: string;
  promptTurns?: PromptTurn[];
  /**
   * Unified `TestStep[]` model (Phase 3). When present this is the source of
   * truth for execution and the single sequential step executor runs it
   * directly. `promptTurns`/`caseType`/`probeConfig` are the legacy fallback
   * the runner converts via `resolveSteps` until the backend emits `steps`.
   */
  steps?: TestStep[];
  inputAnswers?: InputAnswer[];
  /**
   * The case's `toolApprovals`, as the run payload carries them. The approval
   * driver validates them per iteration.
   */
  toolApprovals?: unknown;
  /** Set on a frozen run's cases; see `evals/frozen-run.ts`. */
  frozenRun?: FrozenRunPlan;
  advancedConfig?: {
    system?: string;
    temperature?: number;
    toolChoice?: EvalToolChoice | string;
  } & Record<string, unknown>;
  /**
   * Effective per-iteration match options. Suite-level runs receive this
   * pre-resolved from Convex `precreateIterationsForRun`; single-case
   * runs resolve it in the route handler.
   */
  matchOptions?: import("@/shared/eval-matching").MatchOptionsDTO;
  /**
   * Optional state-based predicate gate evaluated over the iteration
   * transcript after tool-call matching. Definitions are runtime/corpus data
   * in V1 (carried on the case object through the runner, like `matchOptions`);
   * verdicts are persisted to `testIteration.metadata.predicates`. A case
   * passes the predicate gate iff every predicate passes; an absent/empty list
   * is no gate. See `shared/predicates`.
   */
  successPredicates?: import("@/shared/eval-matching").Predicate[];
  /**
   * Per-Run override layered on top of the suite's hostConfig. Carries
   * the editor's in-place tweaks (locale, timezone, hostContext,
   * hostCapabilitiesOverride, hostStyle, etc.) for this iteration only.
   * NOT a property of the test case — present on this type only because
   * it rides alongside the case through the runner, the same way
   * `matchOptions` does. Stamped onto `testCaseSnapshot.hostConfigOverride`
   * for the iteration row. Single-case runs populate it from the
   * request; suite runs leave it undefined.
   */
  hostConfigOverride?: Record<string, unknown>;
  testCaseId?: string;
  /** EFTW-90: a quick run's code evaluators, declared Not run. */
  codeGradingNotRun?: import("./evals/sandbox-phases/code-score-family.js").CodeGradingResult;
  /**
   * Case kind. Absent ⇒ prompt case. `widget_probe` carries `probeConfig`
   * and skips the LLM path entirely (`runTestCase` forks before any model
   * resolution); `model`/`provider` hold display-only sentinels on probe
   * entries and are never resolved.
   */
  caseType?: import("@/shared/probe-config").TestCaseType;
  /** Pinned tool call for `widget_probe` cases. */
  probeConfig?: import("@/shared/probe-config").ProbeConfig;
};

export type RunEvalSuiteOptions = {
  suiteId: string;
  runId: string | null; // null for quick runs
  /** `frozen` replays recorded tool calls with no model; absent is live. */
  mode?: EvalRunMode;
  /**
   * An ENVIRONMENT quick run's committed iteration ids, one per attempt, in
   * attempt order. The backend reserved, inserted and pinned every one of
   * them before this runner was called; the runner executes exactly these
   * rows and never creates one of its own. Quick runs only (`runId` null,
   * one test).
   */
  committedQuickRunIterationIds?: string[];
  /**
   * The run's FROZEN grading-engine position, read from
   * `configSnapshot.gradingEngine` at run start and threaded to every
   * iteration's finalization.
   *
   * ABSENT ⇒ `off`: each finalization writes no score keys. A suite run and a
   * replay always pass it, and a quick run passes `QUICK_RUN_GRADING_MODE`.
   */
  gradingMode?: GradingEngineMode;
  /**
   * The run's FROZEN execution budgets, read from
   * `configSnapshot.executionBudgets` in the `startTestSuiteRun` RESPONSE —
   * the same seam `gradingMode` above arrives on, and for the same reason: the
   * runner reads the launch response, not the row.
   *
   * ABSENT ⇒ resolved locally as `{ authored: undefined }`, which yields the
   * platform defaults byte-for-byte. That is every run launched before the
   * backend writes budgets, so there is no legacy branch below — just a
   * resolution that happens to take the default rung on every field.
   */
  executionBudgets?: ResolvedExecutionBudgets;
  /** Every run of one launch shares this; see `case-jobs.ts`. */
  caseJobKey?: string;
  config: {
    tests: EvalTestCase[];
    environment: {
      /**
       * Legacy display/compat refs. These may be friendly names, not
       * connected server identities; preserve serverBindings with any
       * snapshotted environment before resolving tools for execution.
       */
      servers: string[];
      serverBindings?: Array<{
        serverName: string;
        projectServerId?: string;
      }>;
    };
  };
  /**
   * The PROJECT ENVIRONMENT this run launched from — a `projectEnvironments`
   * doc id. Deliberately NOT inside `config.environment`, which is the servers
   * snapshot, and deliberately not `computerEnvironmentId`, which is a sandbox
   * IMAGE; the three are unrelated despite the shared word.
   *
   * The GRANT BOUNDARY for the run's project secrets, and therefore what a
   * HARNESS iteration's BROKERED external-account credential check must be
   * scoped to. Absent for a legacy (non-environment) run, which grants none.
   */
  projectEnvironmentId?: string;
  /**
   * Why {@link projectEnvironmentId} is absent on a run that HAS an
   * environment. Set ONLY by the replay path: a replay run inherits the source
   * run's `configSnapshot.environmentRef` on the backend, so its boxes really
   * may carry a brokered transform, but no public read projects that ref back
   * out. Copy only — the harness refuses either way, and this just keeps the
   * refusal from blaming an environment selection the reader never made.
   */
  projectEnvironmentUnresolvedReason?: string;
  /** Only caller-supplied inline cases can infer key intent from a native ID. */
  inlineTests?: boolean;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
  orgModelConfigTarget?: ResolveOrgModelConfigTarget;
  convexClient: ConvexHttpClient;
  /** Run reads and the rows the recorder doesn't write (`evals/run-backend.ts`). Absent: Convex. */
  runBackend?: EvalRunBackend;
  /**
   * The caller's model (`mcpjam test`: its own key or MCPJam lease), run in
   * this process. No rail, saved selection, host promotion or org key policy
   * of the runner's applies. Called once per iteration, with its number.
   * Absent: the runner's rails.
   */
  createModel?: (
    modelDefinition: ModelDefinition,
    iteration: { iterationNumber: number },
  ) => LanguageModel;
  /** Iterations of one case at once. Absent: `MCPJAM_EVAL_ITERATION_CONCURRENCY`. */
  iterationConcurrency?: number;
  /** Cancels the run as a user cancel does, as soon as it aborts. */
  abortSignal?: AbortSignal;
  convexHttpUrl: string;
  convexAuthToken: RunBearer;
  mcpClientManager: MCPClientManager;
  accountManagerForCase?: (caseId: string | undefined) => MCPClientManager;
  recorder?: SuiteRunRecorder | null;
  /** Authoritative frozen host config id for a committed quick execution. */
  evalHostConfigId?: string;
  testCaseId?: string; // For quick runs, associate iterations with a specific test case
  compareRunId?: string; // For quick compare runs, group related iterations in metadata
  /**
   * The REWRITE-arm marker from `configSnapshot.toolDescriptionOverride`.
   * Applied to every tool-prep path; stamped onto iteration metadata after
   * prep so eligibility can read `metadata.descriptionExperiment.applied`.
   */
  toolDescriptionOverride?:
    ToolDescriptionOverrideMarker | Record<string, unknown>;
  /**
   * Resolved compat-runtime flag for the suite's host config. When
   * true, widget snapshots captured during this run will have the
   * OpenAI Apps SDK `window.openai` shim injected before they're
   * persisted. Default `false` — caller (route handler) resolves
   * from the suite's `mcpProfile.apps.compatRuntime` + `hostStyle`
   * preset. Absent/undefined preserves SEP-1865 honest behavior.
   */
  suiteInjectOpenAiCompat?: boolean;
  /**
   * Host execution policy extracted from the run's hostConfig snapshot.
   * When present, the runner applies visibility filtering, computes tool
   * exposure signals, and stamps scalar metadata on each iteration for the
   * cross-host dashboard.
   */
  hostExecutionPolicy?: HostExecutionPolicy;
  /**
   * Raw suite hostConfig record. PR 4d threads this through so per-iteration
   * runners can resolve CONFIG fields (`systemPrompt` / `temperature` /
   * `selectedServerIds`) via `resolveExecutionContext` — the runner used
   * to read `advancedConfig.system` only and ignore the suite default.
   */
  suiteHostConfig?: Record<string, unknown> | null;
  harnessRuntimeVenue?: "local" | "hosted";
  /**
   * The run's frozen skills, prepared once at the boundary (`prepareEvalRun`)
   * and forwarded verbatim; every iteration plans its turn's skills from them
   * (`iterationTurnSkills`), and a harness iteration carries that plan out on
   * its box, an empty frozen set clearing it. Absent ⇒ no skills (eval runs
   * never use local-FS skills — decision 10), and a harness box stays as it is;
   * a quick run without an environment stays absent (no run row = no pinning
   * carrier).
   */
  pinnedSkillSource?: PinnedSkillSource;
  toolPolicy?: EvalSuiteFileToolPolicy;
  /**
   * Extra headers stamped on every per-step Convex request of this run.
   *
   * The bench worker's carrier for `x-mcpjam-benchmark-grant`. Forwarded to
   * BOTH backend iteration paths even though a benchmark cell only ever runs an
   * MCPJam-paid model (`/stream`): one option on one type is what keeps the two
   * paths from drifting into "the header is attached on one of them".
   *
   * Never copied on the way down — the caller may rotate a credential inside
   * the object between steps.
   */
  extraHeaders?: Record<string, string>;
  /**
   * The benchmark's write-manifest enforcement, when this run is a hosted
   * benchmark cell.
   *
   * Threaded rather than resolved here for the same reason the grant is: the
   * manifests are pinned in the definition and verified against the claim
   * before a cell launches, so the runner receives a decision it must not
   * re-make. The ledger inside travels by REFERENCE — every iteration writes
   * into the one the run's cleanup will read.
   */
  benchmarkWriteGuard?: BenchmarkWriteGuard;
};

/**
 * Set by the first trial that stops the run; read by skipped trials and
 * finalize. `note` replaces the credit wording when the stop was not credits.
 */
type CreditStop = { exhausted: boolean; recovery?: CreditRecovery; note?: string };

/** One executed iteration inside a suite/quick run (evaluation + optional persisted iteration id). */
export type EvalIterationOutcome = {
  evaluation: EvaluationResult;
  iterationId?: string;
  policyBlockCount?: number;
  creditsExhausted?: boolean;
  /** The step the credit refusal named; it words the run's stop. */
  creditRecovery?: CreditRecovery;
  /** The setup refusal, when the organization's native harness trial is used up. */
  nativeHarnessTrialRefusal?: string;
  timedOut?: boolean;
  skipped?: boolean;
  /**
   * OUR infrastructure failed this trial. The run summary leaves it out of
   * `total`/`passed`/`failed`, as the backend's legacy header does.
   */
  infraError?: EvalInfraError;
  /**
   * The iteration ended `left_recording`: it failed after the run left its
   * recording, so the run summary leaves it out of every count, as the
   * backend's verdict does.
   */
  leftRecording?: true;
  incompleteSkillListing?: boolean;
  incompleteToolListing?: boolean;
};

type GradeableEvalIterationOutcome =
  Pick<
    EvalIterationOutcome,
    "infraError" | "leftRecording" | "skipped" | "timedOut" | "incompleteSkillListing" | "incompleteToolListing"
  > & { evaluation: Pick<EvaluationResult, "passed"> };

export function summarizeGradeableEvalIterations(
  outcomes: readonly GradeableEvalIterationOutcome[],
) {
  const summary = { total: 0, passed: 0, failed: 0 };
  for (const outcome of outcomes) {
    if (
      outcome.infraError ||
      outcome.leftRecording ||
      outcome.incompleteSkillListing ||
      outcome.incompleteToolListing ||
      outcome.skipped
    ) continue;
    summary.total += 1;
    if (outcome.evaluation.passed) summary.passed += 1;
    else summary.failed += 1;
  }
  return summary;
}

/**
 * Did OUR infrastructure fail this iteration? Classifies the failed turn's
 * structured evidence (`evals/infra-error-classification.ts`), stamping a
 * model-call failure with who owns the endpoint this iteration called. Never
 * for a timeout: a budget is the user's ceiling.
 */
export function resolveIterationInfraError(
  result: {
    iterationError?: string;
    timeout?: unknown;
    errorInfra?: InfraFailureEvidence;
  },
  modelEndpoint: ModelEndpointOwnership,
): EvalInfraError | undefined {
  if (!result.iterationError || result.timeout) return undefined;
  const evidence = result.errorInfra;
  return classifyEvalInfraError(
    evidence &&
      !evidence.endpoint &&
      (evidence.source === "backend_model" ||
        evidence.source === "provider_call")
      ? { ...evidence, endpoint: modelEndpoint }
      : evidence,
  );
}

/**
 * D7: narrow a turn's full tool registry down to the subset the model was
 * actually shown, when progressive discovery gated what it could see.
 *
 * `prepared.allTools` (and `selectionToolsForFinish`, captured from it) is
 * always the COMPLETE registry — prepareChatV2 builds it before any step
 * runs. When progressive discovery is enabled, `prepareStep` narrows each
 * step's advertised set to `resolveActiveToolNames(plan, discoveryState)`
 * and only ever adds to `discoveryState.loadedToolIds` (never removes), so
 * by the time a turn finishes, `resolveActiveToolNames` recomputed against
 * that SAME (mutated-in-place) state object gives the full set of names the
 * model was shown across every step of the turn. Passing the unnarrowed
 * registry to D7's selection-tool-catalog would let it see — and blame —
 * metadata for a tool the model never had a chance to read.
 *
 * A no-op (returns `allTools` unchanged) when progressive discovery wasn't
 * enabled for this turn, matching `resolveActiveToolNames`'s own non-plan
 * behavior of exposing everything.
 */
export function narrowToolsToAdvertised(
  allTools: PrepareChatV2Result["allTools"],
  progressivePlan: ProgressiveToolPlan,
  discoveryState: ToolDiscoveryState,
): PrepareChatV2Result["allTools"] {
  if (!progressivePlan.enabled) {
    return allTools;
  }
  const advertisedNames = new Set(
    resolveActiveToolNames(progressivePlan, discoveryState),
  );
  const narrowed: PrepareChatV2Result["allTools"] = {};
  for (const [name, tool] of Object.entries(allTools)) {
    if (advertisedNames.has(name)) {
      narrowed[name] = tool;
    }
  }
  return narrowed;
}

/**
 * True when the provider/backend actually reported token usage. `accumulatedUsage`
 * is initialized to a zero object, so a zero total is indistinguishable from
 * "unmetered" — passing that into the transcript would let `tokenBudgetUnder`
 * pass on runs with no usage data. Only forward usage when something was
 * reported so the predicate can fail closed otherwise.
 */
function hasReportedUsage(usage: UsageTotals): boolean {
  return (
    (usage.totalTokens ?? 0) > 0 ||
    (usage.inputTokens ?? 0) > 0 ||
    (usage.outputTokens ?? 0) > 0
  );
}

export type RunEvalSuiteWithAiSdkResult = {
  /** Only set when `runId === null` (quick run); one entry per (test × run index) in suite order. */
  quickRunIterationOutcomes?: EvalIterationOutcome[];
};

const MAX_STEPS = 20;

// ── Run-lifecycle guards ────────────────────────────────────────────────────
// A suite run must always terminate: a hung LLM call or browser render can
// otherwise leave the run "running" forever (and hold a headless Chromium).
// These bound it — a 20-min whole-run cap, a 10-min per-iteration cap, periodic
// liveness heartbeats, and a cancellation poll — all surfacing through one
// `EvalRunStoppedError` that aborts in-flight work and finalizes the run.
const EVAL_CANCEL_POLL_MS = 10 * 1000;
const EVAL_ABORT_GRACE_MS = 30 * 1000;
const EVAL_HEARTBEAT_MS = 15 * 1000;

type EvalRunStopReason = "user_cancelled" | "run_timeout" | "iteration_timeout";

class EvalRunStoppedError extends Error {
  readonly stopReason: EvalRunStopReason;
  readonly terminalStatus: "cancelled" | "timed_out";
  readonly notes: string;

  constructor(args: {
    stopReason: EvalRunStopReason;
    terminalStatus: "cancelled" | "timed_out";
    notes: string;
  }) {
    super(args.notes);
    this.name = "EvalRunStoppedError";
    this.stopReason = args.stopReason;
    this.terminalStatus = args.terminalStatus;
    this.notes = args.notes;
  }
}

/**
 * Did the iteration's OWN clock fire, as opposed to someone cancelling the run?
 *
 * Both arrive as an `AbortError` on the same signal — `runSingleIteration`
 * hands each iteration a signal composed from the run's — so the abort alone
 * says nothing about which bound tripped. `deadlineClockOf` is the
 * discriminator: it reads the clock the deadline stamped on its abort reason,
 * and returns `undefined` for an abort that carries none (a user cancel, a
 * torn-down socket).
 *
 * Checked on BOTH the thrown error and the signal's reason because only one of
 * them reliably carries the stamp: the deadline aborts the signal with its own
 * error, but a provider SDK that notices the abort usually raises a fresh,
 * unstamped `AbortError` of its own.
 *
 * Getting this wrong is not a cosmetic mislabel. The iteration runners return
 * a benign "cancelled" result on abort, and if a budget abort takes that path
 * the supervisor sees a normal return inside its grace window and files the
 * timed-out iteration as a completed one — the timeout disappears from the run
 * entirely.
 */
function isIterationBudgetAbort(
  error: unknown,
  signal: AbortSignal | undefined,
): boolean {
  return (
    deadlineClockOf(error) === "iteration" ||
    deadlineClockOf(signal?.reason) === "iteration"
  );
}

/**
 * Is this unwind a STOP rather than a failure or an expired clock?
 *
 * A user cancel, a torn-down socket and an iteration timeout all arrive as a
 * throw on the same signal. The iteration clock is the one case that must NOT
 * be recorded as cancelled — `markIterationTimedOut` already owns it, and
 * calling a timeout a cancellation hides the timeout from the run.
 */
function isCancelUnwind(
  error: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (isIterationBudgetAbort(error, signal)) return false;
  return signal?.aborted === true;
}

/**
 * Did the backend say this run (or its suite) was deleted?
 *
 * Two shapes: the structured refusal (`reason: "eval_parent_deleted"`), which
 * survives production's error masking, and the legacy "not found" /
 * "unauthorized" text, which only a dev deployment shows. A masked
 * "Server Error" matches neither, on purpose: an outage must not cancel runs.
 */
export function isRunDeletedError(error: unknown): boolean {
  if (
    error instanceof ConvexError &&
    (error.data as { reason?: unknown } | undefined)?.reason ===
      "eval_parent_deleted"
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("not found") || message.includes("unauthorized");
}

const RUN_CANCELLED_ERROR = new EvalRunStoppedError({
  stopReason: "user_cancelled",
  terminalStatus: "cancelled",
  notes: "Run cancelled by user",
});

/**
 * Both messages are DERIVED from the resolved budget rather than hardcoded.
 * The old strings said "20 minutes" and "10 minutes" literally, which stopped
 * being true the moment either number became tunable — and a timeout notice
 * that names the wrong number is worse than one that names none.
 */
function runTimeoutError(runTimeoutMs: number): EvalRunStoppedError {
  return new EvalRunStoppedError({
    stopReason: "run_timeout",
    terminalStatus: "timed_out",
    notes: `Run timed out after ${formatBudget(runTimeoutMs)}`,
  });
}

function iterationTimeoutError(unitTimeoutMs: number): EvalRunStoppedError {
  return new EvalRunStoppedError({
    stopReason: "iteration_timeout",
    terminalStatus: "timed_out",
    notes: `Run timed out because an iteration exceeded ${formatBudget(
      unitTimeoutMs,
    )}`,
  });
}

/** Minutes where they divide cleanly, else seconds. Rendering only. */
function formatBudget(ms: number): string {
  if (ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const seconds = Math.round(ms / 1000);
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

/**
 * Kill switch for iteration ISOLATION only (§5).
 *
 * `0` restores the old behaviour — an iteration timeout aborts the whole run —
 * for one release, so a customer surprised by runs that now finish with a
 * verdict instead of exiting 5 has a way back.
 */
/**
 * The platform defaults, resolved through the real resolver.
 *
 * Not a hand-written object: going through `resolveExecutionBudgets` with
 * nothing authored is what guarantees this is byte-identical to what a launch
 * would have frozen, `sources` included. Used for quick runs (which have no
 * launch response at all) and for runs launched before the backend wrote
 * budgets — same path, no legacy branch.
 */
export function defaultEvalExecutionBudgets(): ResolvedExecutionBudgets {
  const resolution = resolveExecutionBudgets({
    defaults: platformExecutionBudgetDefaults("evals"),
    ceilings: platformExecutionBudgetCeilings("evals"),
  });
  if (!resolution.ok) {
    // Unreachable: nothing is authored, so nothing can exceed a ceiling. A
    // throw here would mean the platform table contradicts itself.
    throw new Error(
      "execution budget defaults exceed their own ceilings — the platform table is inconsistent",
    );
  }
  return resolution.resolved;
}

function isolatedIterationTimeoutEnabled(): boolean {
  return process.env.MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT !== "0";
}

function isEvalRunStoppedError(error: unknown): error is EvalRunStoppedError {
  return error instanceof EvalRunStoppedError;
}

type ToolSet = Record<string, any>;

/**
 * The REWRITE-arm marker copied from `configSnapshot.toolDescriptionOverride`.
 * Presence means this run is the rewrite arm; the ORIGINAL arm has none.
 */
type ToolDescriptionOverrideMarker = {
  experimentId: string;
  toolName: string;
  description: string;
  proposalHash: string;
};

type DescriptionExperimentIterationStamp = {
  experimentId: string;
  arm: "rewrite" | "original";
  toolName: string;
  proposalHash: string;
  applied: boolean;
};

/**
 * Iteration metadata is `v.any()` on the backend. Widen past scalars so a
 * nested `descriptionExperiment` object can persist — E2 eligibility reads
 * `metadata.descriptionExperiment.applied === true` and a JSON-stringified
 * value would fail that check.
 */
type IterationMetadataValue =
  | string
  | number
  | boolean
  | DescriptionExperimentIterationStamp
  | TimeoutMetadata
  | CreditRecovery
  | Record<string, unknown>;

type IterationMetadataBase = Record<string, IterationMetadataValue>;

function readToolDescriptionOverrideMarker(
  raw: unknown,
): ToolDescriptionOverrideMarker | undefined {
  if (raw === undefined || raw === null) return undefined;
  // A marker that is present but unreadable is refused, not ignored: an
  // ignored marker would run the whole rewrite arm on the ORIGINAL catalog,
  // spend its trial budget, and report every trial as `overrideNotApplied`.
  // That is fail-safe for the statistics and a silent full-arm spend for
  // the customer.
  if (typeof raw !== "object") {
    throw new Error(
      "configSnapshot.toolDescriptionOverride is present but not an object",
    );
  }
  const o = raw as Record<string, unknown>;
  if (
    typeof o.toolName !== "string" ||
    typeof o.description !== "string" ||
    typeof o.experimentId !== "string" ||
    typeof o.proposalHash !== "string"
  ) {
    throw new Error(
      "configSnapshot.toolDescriptionOverride is missing toolName, description, experimentId or proposalHash",
    );
  }
  return {
    toolName: o.toolName,
    description: o.description,
    experimentId: o.experimentId,
    proposalHash: o.proposalHash,
  };
}

function descriptionOverridesFromMarker(
  marker: ToolDescriptionOverrideMarker | undefined,
): Record<string, string> | undefined {
  if (!marker) return undefined;
  return { [marker.toolName]: marker.description };
}

function applyDescriptionOverridesToToolSet(
  tools: ToolSet,
  overrides: Record<string, string> | undefined,
): number {
  if (!overrides) return 0;
  let applied = 0;
  for (const [name, description] of Object.entries(overrides)) {
    const tool = tools[name];
    if (tool && typeof tool === "object") {
      (tool as { description?: string }).description = description;
      applied += 1;
    }
  }
  return applied;
}

function descriptionExperimentStamp(
  override: ToolDescriptionOverrideMarker,
  applied: boolean,
): DescriptionExperimentIterationStamp {
  return {
    experimentId: override.experimentId,
    arm: "rewrite",
    toolName: override.toolName,
    proposalHash: override.proposalHash,
    applied,
  };
}

/**
 * Stamp the rewrite-arm facts on an iteration's metadata base: the structured
 * stamp the report reads, and `tools_description_overridden`, the exposure
 * count `buildHostIterationMetadata` would emit if a host policy were present.
 * Written here so it exists whether or not the run has a host policy — the
 * verify recipe reads it beside `applied`.
 */
function stampDescriptionExperiment(
  base: IterationMetadataBase,
  override: ToolDescriptionOverrideMarker,
  applied: boolean,
): void {
  base.descriptionExperiment = descriptionExperimentStamp(override, applied);
  if (applied) {
    base.tools_description_overridden = 1;
  }
}

function descriptionAppliedOnPreparedTools(
  allTools: PrepareChatV2Result["allTools"] | undefined,
  override: ToolDescriptionOverrideMarker,
): boolean {
  const prepared = allTools?.[override.toolName];
  return (
    prepared != null &&
    typeof prepared === "object" &&
    "description" in prepared &&
    (prepared as { description?: unknown }).description === override.description
  );
}

/**
 * What to tell the author when a box could not be provisioned.
 *
 * An eval surface has no separate "notice" channel — a failed setup IS the
 * message the author reads — so the wording has to carry the whole story:
 *
 *   - the DESKTOP refusals (`desktop_pin_conflict`, `desktop_not_advertised`,
 *     `desktop_unavailable`) already arrive as a sentence written for a human
 *     ("this run pins a custom environment AND advertises the browser tool…"),
 *     so they are passed through verbatim. Wrapping them in
 *     "Could not provision the eval's reproducible sandbox: <409>" would bury
 *     the one part the author can act on.
 *   - CAPACITY is a WAIT, not a mistake, and which budget was hit decides what
 *     the author does about it. A desktop wait is a different sentence — and a
 *     different remedy — from "this deployment is full".
 */
const DESKTOP_SETUP_REFUSAL_CODES = new Set([
  "desktop_pin_conflict",
  "desktop_not_advertised",
  "desktop_unavailable",
  "runtime_kind_mismatch",
]);

export function describeEvalSandboxRefusal(refusal: {
  status: number;
  error: string;
  code?: string;
  resource?: string;
}): string {
  if (refusal.code && DESKTOP_SETUP_REFUSAL_CODES.has(refusal.code)) {
    return refusal.error;
  }
  if (refusal.code === "at_capacity" && refusal.error === CAPACITY_TIMEOUT) return CAPACITY_TIMEOUT;
  if (refusal.status === 503) {
    return refusal.resource === "desktop"
      ? `Waiting on desktop (browser) capacity for this organization: ${refusal.error}`
      : `Waiting on sandbox capacity: ${refusal.error}`;
  }
  return `Could not provision the eval's reproducible sandbox: ${refusal.error}`;
}

function throwIfDescriptionOverrideOnHarness(
  override: ToolDescriptionOverrideMarker | undefined,
  harness: string | undefined,
): void {
  if (!override || !harness) return;
  throw new WebRouteError(
    400,
    ErrorCode.VALIDATION_ERROR,
    "Description overrides are only supported on the emulated engine.",
    { reason: "DESCRIPTION_OVERRIDE_ENGINE_UNSUPPORTED" },
  );
}

type ToolCall = {
  toolName: string;
  arguments: Record<string, any>;
  /**
   * The provider's id for this call, when the source part carried one.
   *
   * Declared here rather than smuggled in behind a cast: this value is BOTH
   * read locally (`extractToolCallsExcludingPolicyBlocks` matches blocked
   * calls by it) and persisted (`updateTestIteration.actualToolCalls`), and
   * the casts that used to hide it are how it reached a Convex validator that
   * had never been told about it — an unknown field there is a hard
   * ArgumentValidationError, so every tool-calling iteration failed to
   * finalize. Keeping it on the type is what makes the persistence boundary
   * type-checked again.
   */
  toolCallId?: string;
};
type TraceSnapshotKind = "step_finish" | "turn_finish" | "failure";

function getServerLabelForEvalError(
  serverId: string,
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined,
): string {
  const binding = environment?.serverBindings?.find(
    (entry) =>
      entry.projectServerId === serverId ||
      entry.projectServerId?.toLowerCase() === serverId.toLowerCase(),
  );
  return binding?.serverName || serverId;
}

function readinessLabel(manager: MCPClientManager, id: string, environment: RunEvalSuiteOptions["config"]["environment"] | undefined) {
  const label = getServerLabelForEvalError(id, environment);
  return label === id ? managerServerLabel(manager, id) || id : label;
}

/** MCPJam's MCP resource tools, under the client that this case runs as. */
function evalMcpResourceTools(
  test: Pick<EvalTestCase, "hostConfigOverride">,
  suiteHostConfig: RunEvalSuiteOptions["suiteHostConfig"],
) {
  return {
    mcpResourceTools: mcpResourceToolsEnabledFor("eval"),
    modelResources: modelResourcesPolicyFromMcpProfile(
      test.hostConfigOverride?.mcpProfile ?? suiteHostConfig?.mcpProfile,
    ),
  };
}

/** Each selected server's name for the model's server instructions. */
function serverNamesForEval(
  serverIds: readonly string[],
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined,
  climbLabel?: ClimbServerInstructionLabel,
): Record<string, string> {
  const names = Object.fromEntries(
    serverIds.map((id) => [id, getServerLabelForEvalError(id, environment)]),
  );
  if (!climbLabel || !Object.hasOwn(names, climbLabel.serverId)) return names;

  const { serverId, label } = climbLabel;
  const taken = Object.entries(names).some(
    ([id, name]) => id !== serverId && (name.trim() || id) === label.trim(),
  );
  if (taken) {
    logger.warn(
      "[evals] Climb server instruction label is in use by another selected server",
      { mockServerId: serverId },
    );
    return names;
  }
  names[serverId] = label;
  return names;
}

function isMissingRuntimeServerError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /unknown mcp server/i.test(message) ||
    /not connected/i.test(message) ||
    /server .* is not connected/i.test(message)
  );
}

class EvalSetupPhaseError extends WebRouteError {
  readonly serverId: string;
  readonly phase: SetupPhase;

  constructor(args: {
    status: number;
    code: ErrorCode;
    message: string;
    serverId: string;
    phase: SetupPhase;
    details?: Record<string, unknown>;
  }) {
    super(args.status, args.code, args.message, {
      ...args.details,
      serverId: args.serverId,
      phase: args.phase,
    });
    this.name = "EvalSetupPhaseError";
    this.serverId = args.serverId;
    this.phase = args.phase;
  }
}

function throwSetupPhaseError(args: {
  serverId: string;
  phase: SetupPhase;
  error: unknown;
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined;
  /** The observer's explanation, when it recorded one for this failure. */
  detail?: SetupFailureDetail;
}): never {
  const credentialFailure = credentialFailureMessage(args.error);
  const failureLine = credentialFailure ?? args.detail?.line;
  const serverLabel = getServerLabelForEvalError(
    args.serverId,
    args.environment,
  );
  if (isMissingRuntimeServerError(args.error) || args.phase === "connection") {
    // The "is not connected" clause stays: callers and tests key on it. The
    // reason follows it, so the run error, every setup_failed row's `error`,
    // the API and the CLI all carry the explanation.
    const setupError = new EvalSetupPhaseError({
      status: 409,
      code: ErrorCode.SERVER_UNREACHABLE,
      message: failureLine
        ? `Could not start eval because "${serverLabel}" is not connected: ${failureLine}`
        : `Could not start eval because "${serverLabel}" is not connected. Reconnect the server and try again.`,
      serverId: args.serverId,
      phase: args.phase,
      details: {
        serverId: args.serverId,
        serverName: serverLabel,
        ...(failureLine ? { cause: failureLine } : {}),
      },
    });
    setupError.cause = args.error;
    if (args.detail) setupError.normalized = args.detail.normalized;
    throw setupError;
  }
  const cause =
    args.detail?.line ??
    (args.error instanceof Error ? args.error.message : String(args.error));
  // A server's own answer (a mock names the tool it edits that the real server lost).
  const refusal = args.detail ? undefined : serverRefusalText(args.error);
  const listError = new EvalSetupPhaseError({
    status: 502,
    code: ErrorCode.SERVER_UNREACHABLE,
    message: args.detail
      ? `Could not start eval because "${serverLabel}" failed to list tools: ${args.detail.line}`
      : refusal
        ? `Could not start eval because "${serverLabel}" failed to list tools: ${refusal}`
        : `Could not start eval because "${serverLabel}" failed to list tools. Reconnect the server and try again.`,
    serverId: args.serverId,
    phase: args.phase,
    details: {
      serverId: args.serverId,
      serverName: serverLabel,
      cause,
    },
  });
  listError.cause = args.error;
  if (args.detail) listError.normalized = args.detail.normalized;
  throw listError;
}

async function getEvalToolsForAiSdkOrThrow(args: {
  mcpClientManager: MCPClientManager;
  serverIds: string[];
  includeAppOnly: boolean;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /**
   * Resolved task seam, or absent for tasks-off. Eval is the one surface the
   * matrix resolves to `await`: nobody is watching a tab during a run, so a
   * handle for someone to follow later is the same as returning nothing.
   */
  tasks?: ToolTaskSeamOptions;
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined;
  setupObserver?: RunSetupObserver;
  toolDescriptionOverrides?: Record<string, string>;
}): Promise<ToolSet> {
  // `undefined` ⇒ the no-options overload, keeping a default run byte-identical.
  // `needsApproval` is deliberately not an input here: an eval run is auto-deny
  // by construction, so the AI SDK approval flag has nothing to gate.
  const toolOptions = mcpToolOptionsFor({
    includeAppOnly: args.includeAppOnly,
    modelVisibleMcpToolResults: args.modelVisibleMcpToolResults,
    tasks: args.tasks,
    toolDescriptionOverrides: args.toolDescriptionOverrides,
  });

  const now = () => Date.now();
  const observer = args.setupObserver;
  const firstError: { error: unknown; serverId: string; phase: SetupPhase }[] =
    [];

  // ONE round trip per server. `getToolsForAiSdk` already ensures the
  // session before it lists, so probing connect separately would make every
  // lazily-connected run hit the customer's server twice for no new
  // information. `Promise.allSettled` does not abort in-flight siblings, so
  // this single barrier is what keeps folding race-free: every expected
  // target has settled before `buildSignals` runs, and a discovery failure
  // can never be folded while another server's connect is still open.
  const perServerTools = await Promise.allSettled(
    args.serverIds.map(async (serverId) => {
      const startedAt = now();
      const alreadyConnected =
        args.mcpClientManager.getConnectionStatus(serverId) === "connected";
      // One call cannot time the two phases apart. An already-connected
      // server spent the whole call listing; a lazily-connected one is
      // credited to connect, with the list window closing at the same
      // instant. Neither phase ever claims more than the call took.
      const splitAt = (endedAt: number) =>
        alreadyConnected ? startedAt : endedAt;
      try {
        const tools = toolOptions
          ? await args.mcpClientManager.getToolsForAiSdk(
              [serverId],
              toolOptions,
            )
          : await args.mcpClientManager.getToolsForAiSdk([serverId]);
        const endedAt = now();
        observer?.recordConnect(serverId, {
          outcome: "ok",
          startedAt,
          endedAt: splitAt(endedAt),
        });
        observer?.recordToolsList(serverId, {
          outcome: "ok",
          startedAt: splitAt(endedAt),
          endedAt,
        });
        return tools;
      } catch (error) {
        const endedAt = now();
        const connected =
          args.mcpClientManager.getConnectionStatus(serverId) === "connected";
        if (!connected || isMissingRuntimeServerError(error)) {
          // A connect miss: tools/list never ran for this server, so it
          // gets NO discovery observation. `foldPhase` reads that absence
          // as "the phase never executed" rather than as a failed list.
          observer?.recordConnect(serverId, {
            outcome: "failed",
            error,
            challenge: connectionChallengeFor(
              args.mcpClientManager.getServerConfig?.(serverId)?.baseFetch,
              error,
            ),
            startedAt,
            endedAt,
          });
          firstError.push({ error, serverId, phase: "connection" });
          return null;
        }
        observer?.recordConnect(serverId, {
          outcome: "ok",
          startedAt,
          endedAt: splitAt(endedAt),
        });
        observer?.recordToolsList(serverId, {
          outcome: "failed",
          error,
          challenge: connectionChallengeFor(
            args.mcpClientManager.getServerConfig?.(serverId)?.baseFetch,
            error,
          ),
          startedAt: splitAt(endedAt),
          endedAt,
        });
        firstError.push({ error, serverId, phase: "discovery" });
        return null;
      }
    }),
  );

  if (observer) {
    const signals = observer.buildSignals();
    if (signals?.connection?.attribution === "theirs") {
      await observer.ensureEgressCanary();
    }
  }

  if (firstError.length > 0) {
    // Connection failures dominate: a mixed bag must never earn
    // `connection: failed` from a later discovery throw.
    const connectFail = firstError.find((row) => row.phase === "connection");
    const chosen = connectFail ?? firstError[0]!;
    throwSetupPhaseError({
      serverId: chosen.serverId,
      phase: chosen.phase,
      error: chosen.error,
      environment: args.environment,
      detail: observer?.failureDetail(chosen.serverId, chosen.phase),
    });
  }

  const flattened: ToolSet = {};
  for (const result of perServerTools) {
    if (result.status === "fulfilled" && result.value) {
      Object.assign(flattened, result.value);
    }
  }
  return flattened;
}

/**
 * Refuses a launch whose tool snapshot could not list a server. Creating the
 * run reserves iterations and charges `eval_step`, and the runner would then
 * fail the same server in `getEvalToolsForAiSdkOrThrow` — so the caller gets
 * that same setup error here, before anything is charged, not a failed run.
 */
export function throwIfEvalToolSnapshotFailed(args: {
  toolSnapshot: ServerToolSnapshot;
  mcpClientManager: MCPClientManager;
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined;
}): void {
  const failures = args.toolSnapshot.servers.flatMap((server) => {
    if (server.captureError === undefined) return [];
    const connected =
      args.mcpClientManager.getConnectionStatus(server.serverId) ===
      "connected";
    const phase: SetupPhase =
      !connected || isMissingRuntimeServerError(server.captureError)
        ? "connection"
        : "discovery";
    return [{ serverId: server.serverId, phase, error: server.captureError }];
  });
  // Same precedence as the runner: a connection failure is the one to report.
  const chosen =
    failures.find((failure) => failure.phase === "connection") ?? failures[0];
  if (!chosen) return;
  throwSetupPhaseError({
    serverId: chosen.serverId,
    phase: chosen.phase,
    error: new Error(chosen.error),
    environment: args.environment,
  });
}

export function resolveConfiguredServerIds(args: {
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined;
  mcpClientManager: MCPClientManager;
}): string[] {
  const configuredServerRefs = args.environment?.servers ?? [];
  if (configuredServerRefs.length === 0) {
    return [];
  }

  const availableServerIds = listBaseServers(args.mcpClientManager);
  if (availableServerIds.length === 0) {
    return configuredServerRefs;
  }

  const availableServerIdsSet = new Set(availableServerIds);
  const availableServerIdByLowercase = new Map(
    availableServerIds.map((serverId) => [serverId.toLowerCase(), serverId]),
  );
  const projectServerIdByName = new Map<string, string>();
  const serverNameByProjectServerId = new Map<string, string>();

  for (const binding of args.environment?.serverBindings ?? []) {
    if (typeof binding.serverName !== "string") {
      continue;
    }
    const serverName = binding.serverName.trim();
    const projectServerId =
      typeof binding.projectServerId === "string"
        ? binding.projectServerId.trim()
        : "";
    if (!serverName || !projectServerId) {
      continue;
    }
    projectServerIdByName.set(serverName.toLowerCase(), projectServerId);
    serverNameByProjectServerId.set(projectServerId.toLowerCase(), serverName);
  }

  const resolvedServerIds: string[] = [];
  const seen = new Set<string>();

  for (const serverRef of configuredServerRefs) {
    if (typeof serverRef !== "string") {
      continue;
    }
    const trimmedServerRef = serverRef.trim();
    if (!trimmedServerRef) {
      continue;
    }

    const normalizedServerId = availableServerIdsSet.has(trimmedServerRef)
      ? trimmedServerRef
      : (availableServerIdByLowercase.get(trimmedServerRef.toLowerCase()) ??
        (() => {
          const projectServerId = projectServerIdByName.get(
            trimmedServerRef.toLowerCase(),
          );
          if (projectServerId) {
            return (
              (availableServerIdsSet.has(projectServerId)
                ? projectServerId
                : undefined) ??
              availableServerIdByLowercase.get(projectServerId.toLowerCase())
            );
          }

          const serverName = serverNameByProjectServerId.get(
            trimmedServerRef.toLowerCase(),
          );
          if (serverName) {
            return (
              (availableServerIdsSet.has(serverName)
                ? serverName
                : undefined) ??
              availableServerIdByLowercase.get(serverName.toLowerCase())
            );
          }

          return undefined;
        })() ??
        trimmedServerRef);

    if (seen.has(normalizedServerId)) {
      continue;
    }
    seen.add(normalizedServerId);
    resolvedServerIds.push(normalizedServerId);
  }

  return resolvedServerIds;
}

type ResolvedEvalTestCase = {
  promptTurns: PromptTurn[];
  query: string;
  expectedToolCalls: ToolCall[];
  expectedOutput?: string;
  advancedConfig?: Record<string, unknown>;
};

/**
 * `advancedConfig.reasoningEffort` was a claim nothing ever applied (the runner
 * reads only `temperature`), and the v1 API no longer accepts it. A value still
 * stored on an older case is REFUSED rather than run as if it had been applied:
 * the effort a case runs at is `models[].selection.settings.reasoningEffort`.
 */
export function assertNoStoredAdvancedReasoningEffort(
  advancedConfig: Record<string, unknown> | undefined,
): void {
  if (advancedConfig?.reasoningEffort === undefined) return;
  throw new ModelResolutionRefusalError([
    {
      code: "capability_missing",
      reason:
        "advancedConfig.reasoningEffort is not applied by the runner. Save the effort on the case's model instead (models[].selection.settings.reasoningEffort).",
      evidence: { setting: "reasoningEffort", source: "advancedConfig" },
    },
  ]);
}

function resolveEvalTestCase(test: EvalTestCase): ResolvedEvalTestCase {
  // Backend + route now emit `steps` (no promptTurns). The legacy per-turn
  // execution loops still consume `PromptTurn[]`, so bridge steps → turns here
  // (the single resolver every loop reads). Falls back to the legacy
  // promptTurns/probe path when a case carries no steps.
  const promptTurns = resolveCasePromptTurns(test, test.useResolvedMatchOptions);
  const legacy = deriveLegacyPromptFields(promptTurns);
  return {
    promptTurns,
    query: legacy.query,
    expectedToolCalls: legacy.expectedToolCalls,
    expectedOutput: legacy.expectedOutput,
    advancedConfig: stripPromptTurnsFromAdvancedConfig(test.advancedConfig),
  };
}

/**
 * Resolve a test case into the unified `TestStep[]` the sequential step
 * executor consumes. Prefers an explicit `test.steps` (the forward contract,
 * once the backend emits it); otherwise converts the legacy `promptTurns`
 * (including a legacy `widget_probe`'s top-level `probeConfig`, surfaced as a
 * pinned turn) via `promptTurnsToSteps`. This is the single bridge from the
 * legacy per-turn model to `Step[]` on the server.
 */
export function resolveSteps(test: EvalTestCase): TestStep[] {
  if (Array.isArray(test.steps) && test.steps.length > 0) {
    return normalizeSteps(test.steps);
  }
  const turns = resolvePromptTurnsWithLegacyProbe(test);
  return promptTurnsToSteps(turns);
}

/**
 * Represent a legacy `widget_probe` row as a single model-free pinned turn so
 * the unified engine sees ONE shape (routing, server resolution, the iteration
 * loop). Post-migration rows already carry the pinned turn, so this is a no-op
 * for them. Idempotent.
 */
function normalizeTestForPinnedTurns(test: EvalTestCase): EvalTestCase {
  if (test.caseType !== "widget_probe" || !test.probeConfig) {
    return test;
  }
  // Shared with the editor's editForm seeding so the legacy-detection rule
  // lives in one place.
  const turns = resolvePromptTurnsWithLegacyProbe(test);
  return turns.some(isPinnedTurn) ? { ...test, promptTurns: turns } : test;
}

/**
 * Resolve a pinned turn's server reference (stable id first, display-name
 * fallback) to a connected manager key, through the same binding maps the LLM
 * path uses. `undefined` ⇒ not connected in this run (the iteration records a
 * not-connected failure instead of throwing the whole run away). Lifted from
 * the former `widget_probe` fork.
 */
function resolvePinnedServerKey(
  pinned: PinnedToolCall,
  environment: RunEvalSuiteOptions["config"]["environment"] | undefined,
  selectedServers: string[],
  mcpClientManager: MCPClientManager,
  recorder: SuiteRunRecorder | null | undefined,
): string | undefined {
  if (recorder?.experiment?.pair) {
    const target = resolvePairedPin(recorder, pinned);
    return target && selectedServers.includes(target) &&
      listBaseServers(mcpClientManager).includes(target) &&
      mcpClientManager.getConnectionStatus(target) === "connected"
      ? target : undefined;
  }
  const connected = new Set(selectedServers);
  const candidates = [pinned.serverId, pinned.serverName].filter(
    (ref): ref is string => !!ref,
  );
  for (const candidate of candidates) {
    const [resolved] = resolveConfiguredServerIds({
      environment: {
        servers: [candidate],
        serverBindings: environment?.serverBindings,
      },
      mcpClientManager,
    });
    if (resolved && connected.has(resolved)) {
      return resolved;
    }
  }
  return undefined;
}

function buildPromptTraceSummaries(
  evaluation: MultiTurnEvaluationResult,
  turnCheckResults: PredicateResult[] = [],
): PromptTraceSummary[] {
  return evaluation.promptSummaries.map((summary) => {
    const perTurn = turnCheckResults.filter(
      (r) =>
        r.scope?.kind === "turn" && r.scope.promptIndex === summary.promptIndex,
    );
    return {
      promptIndex: summary.promptIndex,
      prompt: summary.prompt,
      expectedToolCalls: summary.expectedToolCalls,
      actualToolCalls: summary.actualToolCalls,
      expectedOutput: summary.expectedOutput,
      passed: summary.passed,
      ...(perTurn.length ? { predicateResults: perTurn } : {}),
      missing: summary.missing,
      unexpected: summary.unexpected,
      argumentMismatches: summary.argumentMismatches.map((mismatch) => {
        const mismatchedArguments = new Set<string>([
          ...Object.keys(mismatch.expectedArgs ?? {}),
          ...Object.keys(mismatch.actualArgs ?? {}),
        ]);

        return {
          expected: {
            toolName: mismatch.toolName,
            arguments: mismatch.expectedArgs,
          },
          actual: {
            toolName: mismatch.toolName,
            arguments: mismatch.actualArgs,
          },
          mismatchedArguments: Array.from(mismatchedArguments).filter(
            (key) =>
              JSON.stringify(mismatch.expectedArgs?.[key]) !==
              JSON.stringify(mismatch.actualArgs?.[key]),
          ),
        };
      }),
      ...(summary.retries?.length ? { retries: summary.retries } : {}),
    };
  });
}

function appendPartialToolCallsToPrompt(params: {
  toolsCalledByPrompt: ToolCall[][];
  promptIndex: number;
  partialResponseMessages: ModelMessage[];
  accountRouting: AccountRouting | undefined;
}) {
  if (params.promptIndex < 0 || params.partialResponseMessages.length === 0) {
    return;
  }

  const partialToolCalls = routeToolCalls(
    extractToolCallsFromConversation({
      messages: params.partialResponseMessages,
    }),
    params.accountRouting,
  );
  if (partialToolCalls.length === 0) {
    return;
  }

  const existingToolCalls = Array.isArray(
    params.toolsCalledByPrompt[params.promptIndex],
  )
    ? params.toolsCalledByPrompt[params.promptIndex]!
    : [];

  params.toolsCalledByPrompt[params.promptIndex] = mergeToolCalls(
    existingToolCalls,
    partialToolCalls,
  );
}

function toStreamToolCalls(toolCalls: ToolCall[]): EvalStreamToolCall[] {
  return toolCalls.map((toolCall) => ({
    toolName: toolCall.toolName,
    arguments: toolCall.arguments,
    ...(toolCall.toolCallId ? { toolCallId: toolCall.toolCallId } : {}),
  }));
}

function buildTraceSnapshotEvent(params: {
  turnIndex: number;
  stepIndex?: number;
  snapshotKind: TraceSnapshotKind;
  messages: ModelMessage[];
  spans: EvalTraceSpan[];
  usage: UsageTotals;
  actualToolCalls: ToolCall[];
  prompts?: PromptTraceSummary[];
}): Extract<EvalStreamEvent, { type: "trace_snapshot" }> {
  const trace: EvalTraceBlobV1 = {
    traceVersion: 1,
    messages: params.messages,
    ...(params.spans.length > 0 ? { spans: params.spans } : {}),
    ...(params.prompts && params.prompts.length > 0
      ? { prompts: params.prompts }
      : {}),
  };

  return {
    type: "trace_snapshot",
    turnIndex: params.turnIndex,
    ...(typeof params.stepIndex === "number"
      ? { stepIndex: params.stepIndex }
      : {}),
    snapshotKind: params.snapshotKind,
    trace: sanitizeForConvexTransport(trace),
    actualToolCalls: sanitizeForConvexTransport(
      toStreamToolCalls(params.actualToolCalls),
    ),
    usage: {
      inputTokens: params.usage.inputTokens ?? 0,
      outputTokens: params.usage.outputTokens ?? 0,
      totalTokens: params.usage.totalTokens ?? 0,
    },
  };
}

/**
 * The Convex `testCaseSnapshot` validator moved to the unified `steps` model and
 * REJECTS the legacy `promptTurns` field — `ArgumentValidationError: Object
 * contains extra field 'promptTurns'`. That error is swallowed by the
 * iteration-create try/catch, so the run streams a result but NOTHING lands in
 * Runs. Convert `promptTurns → steps` (the canonical adapter) and drop the
 * legacy field so the write validates. No-op when there's no `promptTurns`
 * (already steps-shaped) — and prefers an existing `steps` array if present.
 */
function snapshotWithStepsForConvex(
  snapshot: Record<string, unknown>,
): Record<string, unknown> {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !("promptTurns" in snapshot)
  ) {
    return snapshot;
  }
  const { promptTurns, steps, ...rest } = snapshot as Record<string, unknown>;
  const resolvedSteps =
    Array.isArray(steps) && steps.length > 0
      ? steps
      : Array.isArray(promptTurns)
        ? promptTurnsToSteps(promptTurns as PromptTurn[])
        : undefined;
  return resolvedSteps ? { ...rest, steps: resolvedSteps } : rest;
}

/**
 * The case snapshot an ENVIRONMENT quick run commits for its attempts — the
 * same fields the legacy path writes when it pre-creates rows, in the Convex
 * wire shape. The backend replaces the model/provider attribution with the
 * environment's; everything else is the case content that runs.
 */
export function buildQuickRunCommitSnapshot(
  test: EvalTestCase,
): Record<string, unknown> {
  const resolvedTest = resolveEvalTestCase(test);
  return sanitizeForConvexTransport(
    snapshotWithStepsForConvex({
      title: test.title,
      query: resolvedTest.query,
      provider: test.provider,
      model: test.model,
      runs: test.runs,
      expectedToolCalls: resolvedTest.expectedToolCalls,
      isNegativeTest: test.isNegativeTest,
      expectedOutput: resolvedTest.expectedOutput,
      ...(test.intent !== undefined ? { intent: test.intent } : {}),
      steps: resolveSteps(test),
      advancedConfig: resolvedTest.advancedConfig,
      matchOptions: test.matchOptions,
      hostConfigOverride: test.hostConfigOverride,
    }),
  ) as Record<string, unknown>;
}

// Helper to create iteration directly (for quick runs without a recorder)
async function createIterationDirectly(
  runBackend: EvalRunBackend,
  params: {
    namedHostId?: string;
    runtimeVenue?: "hosted" | "local";
    /** The harness this quick run executes locally, when it does. */
    localHarnessId?: string | null;
    testCaseId?: string;
    testCaseSnapshot: {
      title: string;
      query: string;
      provider: string;
      model: string;
      runs?: number;
      repetitions?: number;
      passThreshold?: number;
      expectedToolCalls: any[];
      isNegativeTest?: boolean;
      expectedOutput?: string;
      intent?: string;
      steps?: TestStep[];
      promptTurns?: PromptTurn[];
      advancedConfig?: Record<string, unknown>;
      matchOptions?: import("@/shared/eval-matching").MatchOptionsDTO;
      hostConfigOverride?: Record<string, unknown>;
    };
    iterationNumber: number;
    startedAt: number;
    /**
     * A hosted HARNESS iteration keys its disposable computer to this row, and
     * a harness with no box falls back to the member's personal computer. So a
     * failed record refuses the run, carrying the backend's reason, instead of
     * being swallowed.
     */
    requireRecord?: boolean;
  },
): Promise<string | undefined> {
  let iterationId: string | undefined;
  try {
    // ACTION, not the mutation — same starter-pool contention as the suite
    // path above, retried server-side.
    const result = await runBackend.startQuickRunIteration(
      {
        ...(params.namedHostId ? { namedHostId: params.namedHostId } : {}),
        ...(params.runtimeVenue ? { runtimeVenue: params.runtimeVenue } : {}),
        // A local quick run declares the one harness it runs here, so the
        // backend stamps it local exactly when this runner executes it locally
        // (quick runs declared nothing before, which the backend reads as a
        // runner for which "local" means Claude Code alone).
        ...(params.runtimeVenue === "local" && params.localHarnessId
          ? {
              runnerCapabilities: [
                ...runnerCapabilities(),
                ...localHarnessCapabilities([params.localHarnessId]),
              ],
            }
          : {}),
        testCaseId: params.testCaseId,
        testCaseSnapshot: sanitizeForConvexTransport(
          snapshotWithStepsForConvex(params.testCaseSnapshot),
        ),
        iterationNumber: params.iterationNumber,
        startedAt: params.startedAt,
      },
    );

    iterationId = result?.iterationId as string | undefined;
  } catch (error) {
    logger.error("[evals] Failed to create iteration:", error);
    if (params.namedHostId || params.runtimeVenue) throw new Error("Could not record this client's eval iteration. Update the backend before running it.", { cause: error });
    if (params.requireRecord) {
      throw new HarnessIterationRecordError(
        `${HARNESS_ITERATION_RECORD_REQUIRED}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
    return undefined;
  }
  if (!iterationId && params.requireRecord) {
    throw new HarnessIterationRecordError(
      `${HARNESS_ITERATION_RECORD_REQUIRED}: the backend returned no iteration id`,
    );
  }
  return iterationId;
}

const HARNESS_ITERATION_RECORD_REQUIRED =
  "Could not record this eval iteration, which a hosted harness run needs " +
  "to provision its own computer, so the run was refused";

/**
 * Typed so the quick-run settle loop rethrows it: a run refused before it took
 * a row has nothing of its own to answer with, and the route would otherwise
 * report the case's latest iteration, another run's, as this one's result.
 */
class HarnessIterationRecordError extends Error {}

/**
 * Persist a failed iteration row when iteration setup throws BEFORE the
 * per-prompt loop can start (e.g. `prepareChatV2` rejects on Anthropic
 * tool-name validation or meta-tool collisions). Used by the backend
 * runners, which lack the outer try/catch the AI-SDK runners have.
 */
async function persistSetupFailedIteration(args: {
  incompleteToolListing?: boolean;
  iterationId: string | undefined;
  runStartedAt: number;
  errorMessage: string;
  iterationMetadataBase: IterationMetadataBase;
  /**
   * The authored case's stage inputs (`buildStageAuthoredCase`).
   *
   * A setup abort is the one iteration shape that finalizes without ever
   * entering the prompt loop, and the chain has a dedicated verdict for it:
   * every applicable stage `notMeasured` for `setupAborted`, with
   * `failureCategory: "setup"`. Omitted ⇒ no stage keys, which is how a caller
   * that cannot say what the case authored stays honest.
   */
  stageCase?: StageAuthoredCase;
  setupSignals?: StageSetupSignals;
  setupSpans?: EvalTraceSpan[];
  setupAudit?: Record<string, unknown>;
  /** A refused setup step's code, for the run view (`{"code": …}`). */
  errorDetails?: string;
  /**
   * The refusal is the user's configuration working as designed. The
   * backend's `eval_execution_stopped` event skips a row marked this way.
   */
  expectedRefusal?: boolean;
  recorder: SuiteRunRecorder | null;
  convexClient: ConvexHttpClient;
}): Promise<void> {
  const failParams = {
    ...(args.iterationId ? { iterationId: args.iterationId } : {}),
    passed: false,
    toolsCalled: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    messages: [] as ModelMessage[],
    // The environment never came up, so nothing was asked of the server under
    // test. `failed` would report this as the server's problem; `setup_failed`
    // says the harness never got to the question, which is what validity
    // aggregation needs in order to withhold a verdict instead of inventing one.
    status: "setup_failed" as const,
    ...(args.incompleteToolListing ? {
      incompleteToolListing: true,
      errorDetails: JSON.stringify({ code: "server_not_connected" }),
    } : {}),
    startedAt: args.runStartedAt,
    error: args.errorMessage,
    ...(args.errorDetails ? { errorDetails: args.errorDetails } : {}),
    resultSource: "reported" as const,
    metadata: {
      ...args.iterationMetadataBase,
      evalExecutionFailure: {
        phase: "setup",
        reason: "setup_failed",
        ...(args.expectedRefusal ? { expectedRefusal: true } : {}),
      },
      ...buildStageMetadata({
        ...(args.stageCase ? { stageCase: args.stageCase } : {}),
        // No real spans/prompts/messages: the analyzer reads that as
        // `traceAbsent`. When setupSignals are present it measures the top
        // two stages instead of blanking the whole chain.
        ...(args.setupSignals ? { setupSignals: args.setupSignals } : {}),
        status: "setup_failed",
        error: args.errorMessage,
      }),
      ...(args.setupAudit ?? {}),
    },
    ...(args.setupSpans?.length ? { spans: args.setupSpans } : {}),
  };
  await dispatchEvalIterationFinalize({
    recorder: args.recorder,
    convexClient: args.convexClient,
    finishParams: failParams,
  });
}

/**
 * The error an iteration row carries when its case's model selection was
 * refused before execution: the refusal code(s) and reason, in the words the
 * resolver gave (`credential_missing: the saved org connection …`).
 */
export function describeModelRefusalForIteration(
  refusal: ModelResolutionRefusalError,
): string {
  return `Model selection refused — ${refusal.message}`;
}

class SavedReplyConnectionError extends Error {}

/**
 * Record a case's refusal on its pre-created rows: a refused model selection,
 * an unreadable client profile, or a job token the backend stopped renewing.
 * Those rows never ran, so each finalizes `setup_failed` (the verdict is
 * withheld, never a server failure) with the refusal as its error. Only the
 * refused case's PENDING rows are touched; a row another worker already
 * claimed is left alone.
 */
async function persistCaseRefusal(args: {
  runId: string;
  convexClient: ConvexHttpClient;
  runBackend: EvalRunBackend;
  recorder: SuiteRunRecorder | null;
  test: EvalTestCase;
  refusal: Error;
  runStartedAt: number;
}): Promise<void> {
  if (!args.test.testCaseId) return;
  const iterations = await args.runBackend.readRunIterations({
    runId: args.runId,
  });
  const pending = iterations.filter(
    (row) =>
      row.status === "pending" && row.testCaseId === args.test.testCaseId,
  );
  const errorMessage =
    args.refusal instanceof ModelResolutionRefusalError
      ? describeModelRefusalForIteration(args.refusal)
      : args.refusal.message;
  const expectedRefusal =
    args.refusal instanceof ModelResolutionRefusalError &&
    isOrgConfigurationRefusal(args.refusal);
  await Promise.allSettled(
    pending.map((row) =>
      persistSetupFailedIteration({
        iterationId:
          typeof row._id === "string"
            ? row._id
            : typeof row.iterationId === "string"
              ? row.iterationId
              : undefined,
        runStartedAt: args.runStartedAt,
        errorMessage,
        expectedRefusal,
        incompleteToolListing: args.refusal instanceof ServerNotConnected,
        iterationMetadataBase: {},
        stageCase: buildStageAuthoredCase({
          test: args.test,
          turns: args.test.promptTurns,
          caseNeedsModel: true,
        }),
        recorder: args.recorder,
        convexClient: args.convexClient,
      }),
    ),
  );
}

/**
 * Un-strand a run that died at run-level connect / tools-list.
 *
 * Pre-created iterations sit `pending` and `blockTerminal` would otherwise
 * soft-block the terminal transition. Each evidence-carrying write is
 * acknowledged: we re-read the run details after the batch and retry any
 * residual still-pending rows once before the `markSetupPendingIterationsFailed`
 * sweep, so the sweep can never silently strip stage metadata from a row
 * whose write failed.
 */
async function persistRunSetupFailure(args: {
  incompleteToolListing: boolean;
  runId: string;
  convexClient: ConvexHttpClient;
  runBackend: EvalRunBackend;
  recorder: SuiteRunRecorder | null;
  observer: RunSetupObserver;
  errorMessage: string;
  tests: EvalTestCase[];
  runStartedAt: number;
}): Promise<void> {
  const setupSignals = args.observer.buildSignals();
  const setupSpans = args.observer.buildSyntheticSpans(args.runStartedAt);
  const setupAudit = args.observer.buildAuditMetadata();

  const listPending = async (): Promise<Array<
    Record<string, unknown>
  > | null> => {
    try {
      const iterations = await args.runBackend.readRunIterations({
        runId: args.runId,
      });
      return iterations.filter(
        (row) => row.status === "pending",
      );
    } catch (readError) {
      logger.warn("[evals] Failed to read pending setup iterations", {
        runId: args.runId,
        error:
          readError instanceof Error ? readError.message : String(readError),
      });
      return null;
    }
  };

  const persistPending = async (pending: Array<Record<string, unknown>>) => {
    await Promise.allSettled(
      pending.map(async (row) => {
        const iterationId =
          typeof row._id === "string"
            ? row._id
            : typeof row.iterationId === "string"
              ? row.iterationId
              : undefined;
        const test = args.tests.find(
          (candidate) =>
            candidate.testCaseId && candidate.testCaseId === row.testCaseId,
        );
        const snapshot = row.testCaseSnapshot as
          { query?: string; expectedToolCalls?: unknown[] } | undefined;
        await persistSetupFailedIteration({
          iterationId,
          runStartedAt: args.runStartedAt,
          errorMessage: args.errorMessage,
          incompleteToolListing: args.incompleteToolListing,
          iterationMetadataBase: {},
          ...(test
            ? {
                stageCase: buildStageAuthoredCase({
                  test,
                  turns: test.promptTurns,
                  caseNeedsModel: true,
                }),
              }
            : snapshot
              ? {
                  stageCase: buildStageAuthoredCase({
                    test: {
                      query: snapshot.query,
                      expectedToolCalls: snapshot.expectedToolCalls,
                    } as EvalTestCase,
                    caseNeedsModel: true,
                  }),
                }
              : {}),
          ...(setupSignals ? { setupSignals } : {}),
          ...(setupSpans.length ? { setupSpans } : {}),
          ...(setupAudit ? { setupAudit } : {}),
          recorder: args.recorder,
          convexClient: args.convexClient,
        });
      }),
    );
  };

  const first = await listPending();
  if (first) {
    await persistPending(first);
  }
  const afterFirst = await listPending();
  if (afterFirst && afterFirst.length > 0) {
    await persistPending(afterFirst);
  }
  const residual = await listPending();
  if (residual === null || residual.length > 0) {
    try {
      await args.runBackend.markSetupPendingIterationsFailed({
        runId: args.runId,
        error: args.errorMessage,
      });
    } catch (cleanupError) {
      logger.warn("[evals] Failed to mark residual setup iterations failed", {
        runId: args.runId,
        error:
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError),
      });
    }
  }
}

/**
 * Eval-side adapter over the shared terminal finalize step
 * (`browser-artifact-finalize.ts`), which owns the capture-before-teardown
 * ordering for every surface that drives the headless-Chromium harness. Eval
 * runners keep disposing the browser in their own `finally`, so no `teardown`
 * is passed and the behavior here is unchanged.
 */
async function finalizeIterationWithBrowserArtifacts(args: {
  browser: BrowserSessionContext;
  recorder: SuiteRunRecorder | null;
  convexClient: ConvexHttpClient;
  /** The bearer `convexClient` writes with; the evidence uploads use it too. */
  convexAuthToken: RunBearer;
  finishParams: Omit<
    EvalIterationFinishParams,
    "videoBytes" | "videoMime" | "videoMeta"
  >;
  /**
   * The hosted daemon's recording, collected off the box before it was
   * released. Used only when the local harness produced no video of its own —
   * which, on a hosted iteration, is always.
   */
  hostedRecording?: HostedRecording | null;
  /** A web client iteration's video of the vendor's window (`web-turn-video.ts`). */
  vendorVideo?: ScreenVideo | null;
}): Promise<void> {
  await finalizeWithBrowserArtifacts({
    browser: args.browser,
    logScope: "evals",
    ...(args.vendorVideo && !args.hostedRecording
      ? {
          fallbackVideo: {
            bytes: args.vendorVideo.bytes,
            mime: args.vendorVideo.mime,
            meta: vendorVideoMeta(args.vendorVideo),
          },
        }
      : {}),
    ...(args.hostedRecording
      ? {
          fallbackVideo: {
            bytes: args.hostedRecording.bytes,
            mime: args.hostedRecording.mime,
            meta: {
              source: "hosted" as const,
              fps: args.hostedRecording.fps,
              durationMs: args.hostedRecording.durationMs,
              distinctFrames: args.hostedRecording.distinctFrames,
              truncated: args.hostedRecording.truncated,
            },
          },
        }
      : {}),
    sink: {
      kind: "eval",
      recorder: args.recorder,
      convexClient: args.convexClient,
      finishParams: {
        ...args.finishParams,
        convexAuthToken: bearerForCleanup(args.convexAuthToken),
      },
    },
  });
}

type RunIterationBaseParams = {
  test: EvalTestCase;
  runIndex: number;
  /**
   * The run's FROZEN execution budgets. Resolved once at launch and carried
   * down unchanged — the iteration runners slice `turnTimeoutMs` and
   * `turnRetries` out of it rather than re-deriving anything.
   */
  budgets: ResolvedExecutionBudgets;
  iterationDeadlineAt?: number;
  sandboxWait?: SandboxWait;
  /** When the worker last saw the run live; absent when it can't be cancelled. */
  runLiveness?: RunLiveness;
  /**
   * Suite-level raw tool set, kept for `toolSignals` telemetry only.
   * Iteration runners route the actual tool prep through `prepareChatV2`
   * (per PR 1 of the engine consolidation) so eval gets skill tools,
   * progressive-discovery meta-tools, the harness tool-name check, and the
   * system-prompt assembly chat already applies. Removed in a later PR.
   */
  tools: ToolSet;
  /** Server ids the iteration runner hands to `prepareChatV2`. */
  selectedServers: string[];
  /**
   * The settings a case with a saved selection runs with, resolved ONCE per
   * case by `resolveEffectiveModelSettings` (per-run override > saved
   * selection > host defaults). Replaces the runner's own host/advancedConfig
   * temperature when present; absent (legacy case) ⇒ unchanged behaviour.
   */
  effectiveSettings?: EvalEffectiveSettings;
  mcpClientManager: MCPClientManager;
  recorder: SuiteRunRecorder | null;
  testCaseId?: string;
  suiteId?: string;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
  orgModelConfigTarget?: ResolveOrgModelConfigTarget;
  convexClient: ConvexHttpClient;
  runBackend: EvalRunBackend;
  /** See {@link RunEvalSuiteOptions.createModel}. */
  createModel?: RunEvalSuiteOptions["createModel"];
  runId: string | null; // For cancellation checks
  abortSignal?: AbortSignal; // For aborting in-flight requests
  compareRunId?: string;
  /** Rewrite-arm marker — see {@link RunEvalSuiteOptions.toolDescriptionOverride}. */
  toolDescriptionOverride?: ToolDescriptionOverrideMarker;
  /**
   * If supplied, the runner skips the upfront `recordIterationStartWithoutRun`
   * call and reuses this id. Used by `streamTestCase` when `runs > 1` so all N
   * pending rows appear in the iteration history immediately, before iteration
   * #1 finishes.
   */
  precreatedIterationId?: string;
  /**
   * Fired as soon as the iteration's row id is known.
   *
   * The supervisor needs it to write a terminal row when it stops WAITING on
   * this iteration — a user cancel resolves `runIterationUnderBudget`'s abort
   * arm and abandons the iteration promise, so whatever the runner would have
   * returned never arrives. Without this, a stopped trial whose row was
   * created inside the runner (a quick run of a single iteration — nothing
   * pre-creates those) stays `running` forever.
   */
  onIterationStarted?: (iterationId: string) => void;
  /**
   * Suite-level resolved compat-runtime flag — propagated from
   * `RunEvalSuiteOptions.suiteInjectOpenAiCompat`. When true, widget
   * snapshots captured during this iteration get the OpenAI Apps SDK
   * `window.openai` shim injected before persistence. Default behavior
   * (absent/undefined or false) leaves snapshots un-shimmed.
   */
  injectOpenAiCompat?: boolean;
  /** Resolved host execution policy from the run's hostConfig snapshot. */
  hostPolicy?: HostExecutionPolicy;
  /** The run's frozen grading-engine position (see RunEvalSuiteOptions). */
  gradingMode?: GradingEngineMode;
  /** Pre-computed tool exposure signals for this run (set by runEvalSuiteWithAiSdk). */
  toolSignals?: ToolExposureSignals;
  toolPolicy?: EvalSuiteFileToolPolicy;
  toolAnnotations?: ToolAnnotationsLookup;
  toolPolicyWarnings?: string[];
  /** See {@link RunEvalSuiteOptions.benchmarkWriteGuard}. */
  benchmarkWriteGuard?: BenchmarkWriteGuard;
  /** Folded run-level connect / tools-list evidence (D6). */
  setupSignals?: StageSetupSignals;
  /** Synthetic connection/discovery spans (timeline only). */
  setupSpans?: EvalTraceSpan[];
  /** Bounded producer-owned setup audit record. */
  setupAudit?: Record<string, unknown>;
  /**
   * Raw suite hostConfig record — the same one the route layer feeds
   * to `extractHostExecutionPolicy` for the `hostPolicy` field above.
   * PR 4d of the engine consolidation (`~/mcpjam-docs/unification.md`)
   * threads this through so per-iteration runners can resolve CONFIG
   * fields (`systemPrompt` / `temperature` / `selectedServerIds`) off
   * it via `resolveExecutionContext` — the runner used to read
   * `advancedConfig.system` only, leaving the suite-default systemPrompt
   * unused at runtime even though the eval client deliberately omits
   * it from per-case `advancedConfig` (see comment at
   * `client/src/components/evals/use-eval-handlers.ts:302`).
   *
   * Optional so quick-run paths that don't load a suite hostConfig keep
   * working — the resolver treats `null`/`undefined` as "no host opinion;
  * use overrides as-is."
  */
  suiteHostConfig?: Record<string, unknown> | null;
  evalHostConfigId?: string;
  harnessRuntimeVenue?: "local" | "hosted";
  /**
   * Run environment snapshot (servers + serverBindings). Consulted to resolve
   * a pinned-tool-call turn's server reference (id first, display-name
   * fallback) to a manager key — the same binding maps the LLM path uses for
   * its environment. Absent on quick-run paths that pre-resolve servers.
   */
  environment?: RunEvalSuiteOptions["config"]["environment"];
  /**
   * The PROJECT ENVIRONMENT this run launched from — a `projectEnvironments`
   * doc id, and NOT to be confused with either neighbour: `environment` above
   * is the servers snapshot, and `computerEnvironmentId` is a sandbox IMAGE.
   *
   * The grant boundary for the run's project secrets: the ones an agent step
   * or a case's `{{secret:NAME}}` reads, on every path, and on the HARNESS
   * path an external-account credential delivered by a BROKERED secret, which
   * is only composed onto this iteration's box when THIS environment selects
   * it, so the check has to be scoped to it.
   *
   * Absent on a legacy (non-environment) suite run, which grants no secrets.
   */
  projectEnvironmentId?: string;
  /**
   * Why {@link projectEnvironmentId} is absent on a run that HAS an
   * environment. Set ONLY by the replay path: a replay run inherits the source
   * run's `configSnapshot.environmentRef` on the backend, so its boxes really
   * may carry a brokered transform, but no public read projects that ref back
   * out. Copy only — the harness refuses either way, and this just keeps the
   * refusal from blaming an environment selection the reader never made.
   */
  projectEnvironmentUnresolvedReason?: string;
  /** Run caller's Convex bearer — used to provision/release the reproducible
   * eval sandbox when the suite pins a computerEnvironment. */
  convexAuthToken: RunBearer;
  /**
   * The run's frozen skills (see {@link RunEvalSuiteOptions.pinnedSkillSource}).
   * Eval runs NEVER use local-FS skills (decision 10): absent means none.
   */
  pinnedSkillSource?: PinnedSkillSource;
  /**
   * The run's resolved MCP Tasks seam (`resolveToolTaskSeam`, surface
   * `"eval"`), or absent for tasks-off.
   *
   * Resolved ONCE per run, at the run boundary, because the `await` driver it
   * carries is bound to the run's own abort signal — a per-iteration
   * re-derivation would either lose that binding or build a second driver. The
   * emulated path consumes it indirectly (the tool set is already built under
   * it); the HARNESS path needs the seam itself, because `runHarnessTurn`
   * rebuilds its MCP tools and reads `tasks` off the handler options.
   */
  tasks?: ToolTaskSeamOptions;
};

type RunIterationAiSdkParams = RunIterationBaseParams & {
  modelDefinition: ModelDefinition;
  /**
   * A local-runtime org connection's writeback context: after every model
   * turn the iteration posts `/stream/org/local-usage` (the backend never saw
   * the call), carrying the saved `org` selection and the execution record
   * when there is one. Absent on every other rail.
   */
  orgLocalUsage?: EvalOrgLocalUsageContext;
};

/** See {@link RunIterationAiSdkParams.orgLocalUsage}. */
type EvalOrgLocalUsageContext = {
  projectId: string;
  providerKey: string;
  /** The saved `org` selection the case runs under, when it has one. */
  modelSelection?: ModelSelection;
};

type RunIterationBackendParams = RunIterationBaseParams & {
  managerSetupMs?: number;
  harnessDeadlineAt?: number;
  harnessExecutionTarget?: LocalHarnessExecutionTarget;
  convexHttpUrl: string;
  convexAuthToken: RunBearer;
  modelId: string;
  /** Resolved model definition, fed to `prepareChatV2`. */
  modelDefinition: ModelDefinition;
  endpointPath?: "/stream" | "/stream/org";
  extraBodyFields?: Record<string, unknown>;
  /** The selection `extraBodyFields` forwards, typed for a harness turn. */
  modelSelection?: ModelSelection;
  /** The harness runs the model on the customer's own vendor account (Cursor). */
  modelSource?: "external-account";
  /** See {@link RunEvalSuiteOptions.extraHeaders}. */
  extraHeaders?: Record<string, string>;
};

function parseCustomProviderName(modelId: string): string | undefined {
  if (!modelId.startsWith("custom:")) return undefined;

  const [, providerName] = modelId.split(":");
  return providerName || undefined;
}

export const buildModelDefinition = (
  test: Pick<
    EvalTestCase,
    "title" | "model" | "provider" | "selection" | "legacySelection"
  >,
  context?: Pick<
    RunEvalSuiteOptions,
    | "projectEnvironmentId"
    | "orgModelConfig"
    | "modelApiKeys"
    | "suiteHostConfig"
    | "inlineTests"
  >,
): ModelDefinition => {
  // Environment projection can only guess a bare id's provider. Use chat's
  // matcher on the config already loaded for this run, not a second fetch.
  if (
    context?.projectEnvironmentId &&
    context.orgModelConfig &&
    !test.selection &&
    !hasExplicitModelApiKeys(context.modelApiKeys) &&
    test.provider !== "custom" &&
    test.provider !== "bedrock" &&
    test.provider !== "cursor" &&
    test.provider === providerForModelId(test.model) &&
    decideTurnRail({
      selection: test.legacySelection,
      model: { id: test.model, provider: test.provider },
    }) !== "hosted"
  ) {
    const match = matchOrgProviderForModelId(context.orgModelConfig, test.model);
    if (match) return match;
  }
  const supportedModel = getModelById(test.model);
  if (supportedModel?.provider.toLowerCase() === test.provider.toLowerCase()) {
    // Saved suites can carry ambient keys even for hosted cases. Only a
    // direct inline eval implies key intent from a native ID and matching key.
    // Harness admission decides the route without request keys. Switching
    // to a direct provider call here would bypass the admitted runtime.
    if (
      context?.inlineTests &&
      !test.selection &&
      !test.model.includes("/") &&
      lookupProviderApiKey(context.modelApiKeys, test.provider) &&
      !harnessOfHostConfig(context.suiteHostConfig)
    ) {
      return { ...supportedModel, hosted: false };
    }
    return supportedModel;
  }

  const provider = test.provider as ModelProvider;
  const providerQualified =
    test.model.includes("/") &&
    hostedProviderFromCanonicalId(test.model) === provider.toLowerCase();
  const contextModel = getModelById(
    test.model.slice(test.model.indexOf("/") + 1),
  );
  return {
    id: test.model,
    name: test.title || String(test.model),
    provider,
    ...(providerQualified &&
    contextModel?.contextLength !== undefined &&
    getCanonicalModelId(String(contextModel.id), provider) === test.model
      ? { contextLength: contextModel.contextLength }
      : {}),
    ...(provider === "custom"
      ? { customProviderName: parseCustomProviderName(test.model) }
      : {}),
  };
};

function lookupProviderApiKey(
  modelApiKeys: Record<string, string> | undefined,
  provider: string,
): string | undefined {
  return modelApiKeys?.[provider] ?? modelApiKeys?.[provider.toLowerCase()];
}

function hasBaseUrls(baseUrls: BaseUrls): boolean {
  return Boolean(baseUrls.ollama || baseUrls.azure || baseUrls.bedrock);
}

/**
 * The refusal an eval case gets when its organization requires its own
 * provider keys and the case would run on another source (an MCPJam-provided
 * model, a key on this machine, an org model with no cloud org route). Thrown
 * before any provider call, so the case's rows finalize `setup_failed` with
 * "Model selection refused — org_keys_required: …".
 */
function orgKeysRequiredRefusal(
  evidence: Record<string, unknown>,
): ModelResolutionRefusalError {
  return new ModelResolutionRefusalError([
    { code: "org_keys_required", reason: ORG_KEYS_REQUIRED_REASON, evidence },
  ]);
}

function resolveEvalModelRuntime(args: {
  test: EvalTestCase;
  modelDefinition: ModelDefinition;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
}): {
  apiKey: string;
  baseUrls?: BaseUrls;
  customProviders?: CustomProviderConfig[];
} {
  // The direct (in-process) runner calls the provider from this machine. An
  // organization that requires its own keys never exports them, so nothing
  // here may run for it: the dispatcher refuses such cases before they get
  // this far, and this is the belt to that brace.
  if (orgRequiresOwnKeys(args.orgModelConfig)) {
    throw orgKeysRequiredRefusal({
      rail: "direct",
      provider: args.test.provider,
    });
  }
  const orgRuntime = args.orgModelConfig
    ? buildLlmRuntimeConfigFromOrgConfig(args.orgModelConfig)
    : undefined;
  const apiKey =
    lookupProviderApiKey(args.modelApiKeys, args.test.provider) ??
    lookupProviderApiKey(orgRuntime?.modelApiKeys, args.test.provider) ??
    "";

  const provider = args.modelDefinition.provider;
  if (!apiKey && provider !== "ollama" && provider !== "custom") {
    throw new Error(
      `Missing API key for provider ${args.test.provider} (test: ${args.test.title})`,
    );
  }

  return {
    apiKey,
    ...(orgRuntime?.baseUrls && hasBaseUrls(orgRuntime.baseUrls)
      ? { baseUrls: orgRuntime.baseUrls }
      : {}),
    ...(orgRuntime?.customProviders.length
      ? { customProviders: orgRuntime.customProviders }
      : {}),
  };
}

function hasExplicitModelApiKeys(
  modelApiKeys: Record<string, string> | undefined,
): boolean {
  return Boolean(modelApiKeys && Object.keys(modelApiKeys).length > 0);
}

/** The replies the iteration's connection answers with, or the case's own. */
function caseInputAnswers(test: EvalTestCase, manager: MCPClientManager): readonly InputAnswer[] | undefined {
  return inputAnswerResolverOf(manager)?.answers ?? test.inputAnswers;
}

function resolveOrgTargetForEval(
  test: EvalTestCase,
  explicitTarget?: ResolveOrgModelConfigTarget,
): ResolveOrgModelConfigTarget | undefined {
  if (explicitTarget) return explicitTarget;
  const maybeProjectId = (test as { projectId?: unknown }).projectId;
  if (typeof maybeProjectId === "string" && maybeProjectId.trim()) {
    return { projectId: maybeProjectId.trim() };
  }
  return undefined;
}

/**
 * Resolve a case's saved selection to a rail with the local adapter
 * (`model-resolution-local.ts`), or throw its refusal. Pure apart from the
 * throw; the org path's own resolution (and the backend's admission of hosted
 * and org-cloud requests) happens where it always did.
 */
export function resolveEvalSelectionRoute(args: {
  test: EvalTestCase;
  selection: ModelSelection;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
  orgModelConfigTarget?: ResolveOrgModelConfigTarget;
}): {
  rail: "hosted" | "org" | "local";
  wireModelId: string;
  modelDefinition: ModelDefinition;
} {
  const { selection } = args;
  const wireModelId = selection.nativeModelId ?? selection.modelId;
  const base = buildModelDefinition({ ...args.test, model: wireModelId });
  const selectionModel: ModelDefinition = {
    ...base,
    id: wireModelId,
    hosted: selection.source === "hosted",
  };
  const providerKey =
    selection.source === "org" ? deriveOrgProviderKey(selectionModel) : null;
  const result = resolveLocalModelSelection({
    selection,
    purpose: "evalTarget",
    ...(providerKey?.ok ? { orgProviderKey: providerKey.key } : {}),
    hasOrgTarget:
      !isCredentialFreeGithubExecution() &&
      resolveOrgTargetForEval(args.test, args.orgModelConfigTarget) !==
        undefined,
    ...(args.orgModelConfig
      ? { orgProviders: args.orgModelConfig.providers }
      : {}),
    hasLocalKey: (key) => Boolean(lookupProviderApiKey(args.modelApiKeys, key)),
    // The organization requires its own provider keys: hosted and local
    // selections, and org connections the backend did not call eligible, are
    // refused here, before any request is built.
    requireOrgKeys: orgRequiresOwnKeys(args.orgModelConfig),
  });
  if (!result.ok) throw new ModelResolutionRefusalError(result.refusals);
  return {
    rail: result.plan.rail,
    wireModelId: result.plan.wireModelId,
    modelDefinition: selectionModel,
  };
}

/** A case's resolved settings plus the provider options they need on a direct call. */
type EvalEffectiveSettings = EffectiveModelSettings & {
  providerOptions?: DirectProviderOptions;
};

/**
 * The settings a case with a saved selection runs with, resolved ONCE for
 * all of its iterations, on the route it takes. Precedence, highest first:
 * the case's own `advancedConfig` temperature (per-run override) > the saved
 * selection's `settings` > the suite host's defaults. `advancedConfig` carries
 * no effort: a stored `advancedConfig.reasoningEffort` is refused, and the
 * effort is only ever the selection's `settings.reasoningEffort`. A setting the route cannot honour
 * throws the refusal (the case fails with that reason) instead of running a
 * different configuration.
 */
export function resolveEvalCaseSettings(args: {
  test: EvalTestCase;
  selection: ModelSelection;
  modelDefinition: ModelDefinition;
  route: ModelSettingsRoute;
  suiteHostConfig?: Record<string, unknown> | null;
  harnessRuntimeVenue?: "local" | "hosted";
}): EvalEffectiveSettings {
  const { advancedConfig } = resolveEvalTestCase(args.test);
  assertNoStoredAdvancedReasoningEffort(advancedConfig);
  const host = resolveExecutionContext({
    hostConfig: args.suiteHostConfig ?? null,
    precedence: "override-wins",
  });
  const result = resolveEffectiveModelSettings({
    route: args.route,
    modelDefinition: args.modelDefinition,
    override: {
      ...(typeof advancedConfig?.temperature === "number"
        ? { temperature: advancedConfig.temperature }
        : {}),
    },
    selection: args.selection,
    host: {
      ...(host.temperature !== undefined
        ? { temperature: host.temperature }
        : {}),
    },
  });
  if (!result.ok) throw new ModelResolutionRefusalError([result.refusal]);
  return {
    ...result.settings,
    ...(result.providerOptions
      ? { providerOptions: result.providerOptions }
      : {}),
  };
}

/**
 * `/stream/org/local-usage` for one model turn of an eval iteration on a
 * local-runtime org connection: the backend never saw the call, so this is
 * its usage row, and, under a saved `org` selection, the execution record it
 * merges onto the iteration (`evalIterationId`). Resolves with the backend's
 * price for each call, or undefined; it never rejects. An aborted call is not
 * written back (the same rule the chat and swarm writebacks follow: an
 * aborted turn is not billed as completed usage).
 */
function postEvalOrgLocalUsage(args: {
  context: EvalOrgLocalUsageContext;
  event: LocalModelCallSettled;
  modelId: string;
  effectiveSettings: EffectiveModelSettings;
  iterationId: string | undefined;
  runId: string | null;
  convexAuthToken: RunBearer | undefined;
  selectedServers: string[];
}): Promise<Record<string, ModelCallCostEvidence> | undefined> | undefined {
  const { context, event } = args;
  if (event.outcome === "aborted") return undefined;
  const execution = buildLocalExecutionRecord({
    selection: context.modelSelection,
    providerKey: context.providerKey,
    wireModelId: args.modelId,
    effectiveSettings: args.effectiveSettings,
    outcome:
      event.outcome === "ok"
        ? { kind: "ok" }
        : { kind: "error", ...(event.code ? { code: event.code } : {}) },
    at: event.at,
    ...(event.upstreamModel ? { upstreamModel: event.upstreamModel } : {}),
  });
  return postLocalUsage({
    projectId: context.projectId,
    providerKey: context.providerKey,
    model: args.modelId,
    ...(event.usage ? { usage: event.usage } : {}),
    ...(event.calls ? { calls: event.calls } : {}),
    ...(event.finishReason ? { finishReason: event.finishReason } : {}),
    sourceType: "eval",
    // Records a model call that already happened, so after a refused renewal
    // it still goes out with the last token issued rather than throwing here.
    ...(args.convexAuthToken
      ? { authHeader: `Bearer ${bearerForCleanup(args.convexAuthToken)}` }
      : {}),
    ...(args.selectedServers.length ? { serverIds: args.selectedServers } : {}),
    ...(args.iterationId ? { evalIterationId: String(args.iterationId) } : {}),
    ...(args.runId ? { evalRunId: String(args.runId) } : {}),
    ...(context.modelSelection && execution
      ? { modelSelection: context.modelSelection, execution }
      : {}),
  }).catch((error) => {
    logger.warn("[evals] Failed to post local usage", {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  });
}

async function resolveOrgByokEvalRuntime(args: {
  test: EvalTestCase;
  modelDefinition: ModelDefinition;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
  orgModelConfigTarget?: ResolveOrgModelConfigTarget;
  convexAuthToken: RunBearer;
  /**
   * An explicit `org` selection: the org connection is the choice, so keys the
   * request happens to carry do not divert it onto the local path.
   */
  ignoreExplicitModelApiKeys?: boolean;
  /**
   * The saved `org` selection, forwarded to `/stream/org/resolve` so the
   * backend re-checks its connection before handing back any key.
   */
  modelSelection?: ModelSelection;
}): Promise<
  | {
      kind: "cloud";
      providerKey: string;
      target: ResolveOrgModelConfigTarget;
    }
  | {
      kind: "local";
      orgModelConfig: ResolvedOrgModelConfig;
      /** For the `/stream/org/local-usage` writeback. */
      providerKey: string;
      projectId: string;
    }
  | undefined
> {
  if (isCredentialFreeGithubExecution()) return undefined;
  if (
    !args.ignoreExplicitModelApiKeys &&
    hasExplicitModelApiKeys(args.modelApiKeys)
  )
    return undefined;

  const providerKeyResult = deriveOrgProviderKey(args.modelDefinition);
  if (!providerKeyResult.ok) return undefined;

  const target = resolveOrgTargetForEval(args.test, args.orgModelConfigTarget);
  if (!target) return undefined;

  const providerKey = providerKeyResult.key;
  if (!isLocalRuntimeEligible(providerKey)) {
    return { kind: "cloud", providerKey, target };
  }

  if ("organizationId" in target) {
    return { kind: "cloud", providerKey, target };
  }

  const runtime = await resolveOrgProviderRuntimeForTarget(
    target,
    providerKey,
    String(args.modelDefinition.id),
    { bearerToken: bearerNow(args.convexAuthToken) },
    args.modelSelection ? { modelSelection: args.modelSelection } : undefined,
  );
  if (runtime.runtimeLocation === "cloud") {
    return { kind: "cloud", providerKey: runtime.providerKey, target };
  }

  return {
    kind: "local",
    orgModelConfig: { providers: [runtime.provider] },
    providerKey: runtime.provider.providerKey,
    projectId: target.projectId,
  };
}

// PR6: single hosted wrapper for both modes (emit optional). Owns the browser
// harness lifecycle (try/finally guarantees Chromium teardown on every exit).
const runHostedIteration = async (
  params: RunIterationBackendParams & { emit?: StreamEmit },
): Promise<EvalIterationOutcome> => {
  // Shared discovery consumes budget once per client. Time queued behind
  // other iterations is not part of this client's startup.
  params = { ...params, harnessDeadlineAt: startupDeadline(Date.now(), params.managerSetupMs) };
  // First pinned turn's per-call render-budget override (mirrors the local
  // runner's harness creation).
  const pinnedRenderTimeoutMs = resolveEvalTestCase(
    params.test,
  ).promptTurns.find(
    (t) =>
      isPinnedTurn(t) && typeof t.pinnedToolCall?.renderTimeoutMs === "number",
  )?.pinnedToolCall?.renderTimeoutMs;
  const { browserWebmcp, ...widgetSettings } = resolveBrowserWidgetSettings(
    params.suiteHostConfig,
    params.test.hostConfigOverride,
  );
  const browser = await createBrowserSessionContext({
    model: params.test.model,
    mcpClientManager: params.mcpClientManager,
    injectOpenAiCompat: params.injectOpenAiCompat,
    ...widgetSettings,
    contextDelivery: shouldDeliverModelContext(
      params.test.hostConfigOverride?.mcpProfile ?? params.suiteHostConfig?.mcpProfile,
    ),
    ...(pinnedRenderTimeoutMs
      ? { renderTimeoutMs: pinnedRenderTimeoutMs }
      : {}),
  });
  try {
    const project = resolveOrgTargetForEval(params.test, params.orgModelConfigTarget);
    if (params.harnessRuntimeVenue === "local") {
      if (!project || !("projectId" in project)) throw new Error("Local harness evals require a project");
      // The run is prepared for the harness the suite's host selects: each
      // local harness has its own runtime, authorization and grant, and a
      // target minted for one is never valid for another.
      const resources = await prepareLocalHarnessRun({
        bearer: bearerNow(params.convexAuthToken),
        projectId: project.projectId,
        harnessId: localHarnessIdOf(harnessOfHostConfig(params.suiteHostConfig)) ?? "claude-code",
      });
      try { return await runHostedIterationWithBrowser({ ...params, harnessExecutionTarget: resources.target }, browser, browserWebmcp); }
      finally { await resources.cleanup(); }
    }
    return await runHostedIterationWithBrowser(params, browser, browserWebmcp);
  } finally {
    await browser.dispose();
  }
};

// PR4: one dispatcher for both quick-run modes. `emit` present ⇒ streaming
// (SSE iteration runners); absent ⇒ batch (suite/quick-run, recorder terminal).
// The model resolution, precreate-iterations, and run loop are identical; only
// the guard-vs-model-free-fork at the top and the per-branch runner family
// differ. `runTestCase` / `streamTestCase` are thin wrappers below.
// Locate the pending/running iteration row for a (test, runIndex) so a timeout
// or credit stop can settle it. Prefers the known id; otherwise pairs like
// the recorder does: by case, iteration and model, or by case and iteration
// alone for a case with no prompt.
async function findIterationIdForTimeout(args: {
  runBackend: EvalRunBackend;
  runId: string | null;
  knownIterationId?: string;
  test: EvalTestCase;
  runIndex: number;
}): Promise<string | undefined> {
  if (args.knownIterationId) {
    return args.knownIterationId;
  }
  if (args.runId === null) {
    return undefined;
  }

  try {
    const iterations = await args.runBackend.readRunIterations({
      runId: args.runId,
    });
    const open = iterations.filter(
      (iteration: any) =>
        iteration.status === "pending" || iteration.status === "running",
    );
    const resolvedTest = resolveEvalTestCase(args.test);
    // The backend files a case with no prompt under a display-only sentinel
    // model, so its row cannot be matched on the runner's model. A frozen
    // run's prompt cases keep one row per model.
    const caseNeedsModel = Boolean(args.test.frozenRun) || turnsNeedModel({
      caseType: args.test.caseType,
      promptTurns: resolvedTest.promptTurns,
      steps: args.test.steps,
    });
    const matching = findPrecreatedIterationByCase(open, {
      testCaseId: args.test.testCaseId,
      ...(caseNeedsModel
        ? {
            testCaseSnapshot: {
              title: args.test.title,
              query: resolvedTest.query,
              model: args.test.model,
              provider: args.test.provider,
            },
          }
        : {}),
      iterationNumber: args.runIndex + 1,
    });
    return matching?._id as string | undefined;
  } catch (error) {
    logger.warn("[evals] Failed to locate iteration for timeout", {
      runId: args.runId,
      runIndex: args.runIndex,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

async function markIterationTimedOut(args: {
  runBackend: EvalRunBackend;
  runId: string | null;
  knownIterationId?: string;
  precreatedIterationId?: string;
  attemptIdForIteration?: (iterationId: string) => string | undefined;
  test: EvalTestCase;
  runIndex: number;
  /** The budget that expired, so the message names the real number. */
  budgetMs: number;
  /** How long it actually took. Absent under the kill switch. */
  elapsedMs?: number;
}): Promise<void> {
  const iterationId =
    args.knownIterationId ??
    args.precreatedIterationId ??
    (await findIterationIdForTimeout(args));
  if (!iterationId) {
    return;
  }

  const attemptId = args.attemptIdForIteration?.(iterationId);
  const message = `Iteration timed out after ${formatBudget(args.budgetMs)}`;
  try {
    await args.runBackend.updateIteration({
      iterationId,
      ...(attemptId ? { attemptId } : {}),
      status: "timed_out",
      result: "timed_out",
      actualToolCalls: [],
      tokensUsed: 0,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      messages: [{ role: "assistant", content: message }],
      error: message,
      resultSource: "derived",
      metadata: {
        stopReason: "iteration_timeout",
        // WHICH clock fired. `stopReason` alone cannot say: a trial stopped by
        // its iteration cap and one stopped by a hung single turn are the same
        // word, and they are different bugs.
        timeout: {
          clock: "iteration",
          budgetMs: args.budgetMs,
          ...(args.elapsedMs !== undefined
            ? { elapsedMs: args.elapsedMs }
            : {}),
        },
      },
    });
  } catch (error) {
    logger.warn("[evals] Failed to mark timed-out iteration", {
      iterationId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Record a stopped iteration in its own terminal word instead of leaving the
 * row behind.
 *
 * The pre-created `testIteration` row is claimed before the first turn, so an
 * abort that writes nothing leaves it `running` forever: the test case history
 * shows a trial that never ends, and nothing says why it stopped. Mirrors
 * {@link markIterationTimedOut} — same action, same shape. Never throws: the
 * caller is already unwinding a stopped run.
 *
 * WHICH word comes off the abort reason, not from the call site. `abortRun`
 * aborts with the `EvalRunStoppedError` precisely so this can be told apart —
 * a run that blew its own clock reaches the same `isCancelUnwind` path as a
 * person pressing stop, and hardcoding `cancelled` / `user_cancelled` filed
 * every run timeout as a user cancellation. That is the one distinction the
 * row is there to record: "we stopped it" and "you stopped it" are different
 * stories, and only one of them is a bug worth chasing.
 *
 * The iteration clock never arrives here — `isCancelUnwind` sends it to
 * `markIterationTimedOut`, which owns the `iteration_timeout` reason and its
 * `timeout.clock` detail.
 *
 * Idempotent against `cancelTestSuiteRun`, which may have flipped the same row
 * a moment earlier: `internalUpdateTestIteration` ignores writes to a row that
 * is already `cancelled` or `timed_out`.
 */
async function markIterationStopped(args: {
  runBackend: EvalRunBackend;
  iterationId: string | undefined;
  attemptId?: string;
  abortSignal?: AbortSignal;
  /** Calls the iteration dispatched before it stopped. */
  toolCalls?: ToolCall[];
  uncertainWrites?: UncertainWrite[];
}): Promise<void> {
  if (!args.iterationId) return;

  const reason = args.abortSignal?.reason;
  const stop = isEvalRunStoppedError(reason) ? reason : undefined;
  const terminal = stop?.terminalStatus ?? "cancelled";
  const stopReason = stop?.stopReason ?? "user_cancelled";
  const message =
    reason instanceof Error && reason.message
      ? reason.message
      : "Iteration cancelled";
  try {
    await args.runBackend.updateIteration({
      iterationId: args.iterationId,
      ...(args.attemptId ? { attemptId: args.attemptId } : {}),
      status: terminal,
      result: terminal,
      actualToolCalls: sanitizeForConvexTransport(
        (args.toolCalls ?? []).map(({ toolName, arguments: input, toolCallId }) => ({
          toolName,
          arguments: input,
          ...(toolCallId ? { toolCallId } : {}),
        })),
      ),
      tokensUsed: 0,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      messages: [{ role: "assistant", content: message }],
      error: message,
      resultSource: "derived",
      metadata: {
        stopReason,
        // Same `timeout.clock` contract `markIterationTimedOut` writes, so a
        // reader does not have to know which function recorded the row to
        // learn which clock ended it.
        ...(stopReason === "run_timeout"
          ? { timeout: { clock: "run" as const } }
          : {}),
        ...(args.uncertainWrites?.length
          ? { [UNCERTAIN_WRITES_KEY]: args.uncertainWrites }
          : {}),
      },
    });
  } catch (error) {
    logger.warn("[evals] Failed to mark stopped iteration", {
      iterationId: args.iterationId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Run ONE iteration under its own clock.
 *
 * This replaces a `Promise.race` against a bare timer, and the difference is
 * the whole point of the change. A race declares a winner and walks away: the
 * losing iteration keeps running, keeps its model stream open, keeps its
 * sandbox — the timeout bounded the WAIT, not the WORK. Here the budget aborts
 * the iteration's own child signal, so the work actually stops.
 *
 * On expiry this RESOLVES with a timed-out outcome; it must never reject. Its
 * caller is a sequential `for (runIndex…)` loop with no try/catch, so a
 * rejection would skip iterations `runIndex+1..N` of that case entirely. Those
 * rows are pre-created, so they would sit `pending` forever and
 * `completeTestSuiteRun` would refuse the terminal transition until the stale
 * reaper eventually noticed — one slow trial silently costing the rest of its
 * case AND the run's ability to finish.
 *
 * Sequencing on expiry matters and is deliberate: abort, then AWAIT the
 * runner's settle under a grace window, and only then write `timed_out`. The
 * old `onTimeout` was fire-and-forget, which races the runner's own failure
 * write — and `internalUpdateTestIteration` lets `timed_out` overwrite
 * `failed` but never the reverse, so losing that race silently downgrades the
 * row to a product failure.
 */
export async function runIterationUnderBudget<T>(args: {
  run: (iterationSignal: AbortSignal, deadlineAt: number, clock: SandboxWait["clock"]) => Promise<T>;
  /** Parent: the run signal (cancel poller ∧ run deadline ∧ shutdown). */
  runSignal: AbortSignal | undefined;
  unitTimeoutMs: number;
  graceMs: number;
  /** Write the terminal row. Awaited BEFORE this resolves. */
  onTimeout: (elapsedMs: number) => Promise<void>;
  /** The value to resolve with when this iteration ran out of clock. */
  timedOutOutcome: () => T;
}): Promise<T> {
  const handle = withDeadline(args.runSignal, args.unitTimeoutMs, "iteration");
  // Started ONCE and held. Racing `args.run(...)` again would launch a second
  // iteration of the same trial — a second model call, a second sandbox, a
  // second set of rows — which is the opposite of what a timeout is for.
  const running = args.run(handle.signal, Date.now() + args.unitTimeoutMs, handle).then(
    (value) => ({ kind: "settled" as const, value }),
    (error) => ({ kind: "threw" as const, error }),
  );
  try {
    const settled = await Promise.race([
      running,
      whenAborted(handle.signal).then(() => ({ kind: "aborted" as const })),
    ]);

    // The CLOCK is read before the race's winner is honoured, and that
    // ordering is the whole enforcement.
    //
    // It is tempting to take a settled value first — it looks like a trial
    // that beat the buzzer. It usually is not. A runner that handles its own
    // abort resolves in the SAME tick the signal fires, and because its
    // listener was registered before ours (`args.run` is called first), its
    // promise wins this race. So the value arriving here is typically the
    // runner's cancellation stub, produced after the budget expired.
    //
    // The runners now THROW on a budget abort rather than returning that stub,
    // which fixed half the problem and created the other half: a throw takes
    // the `settled.kind === "threw"` arm below and propagates OUT of this
    // helper. `runSingleIteration` must RESOLVE a timed-out outcome, never
    // reject — a rejection means iterations `runIndex+1..N` of that case never
    // start, land `pending`, and block the run's terminal transition until the
    // stale reaper takes the whole run.
    //
    // Reading the clock first covers both shapes at once. There is no way to
    // tell a cancellation stub from a genuine last-moment result, so the
    // conservative reading wins: the clock expired, the iteration timed out.
    // The grace window below is for UNWINDING — letting partial writes land —
    // not for deciding a verdict.
    if (handle.firedClock() === "iteration") {
      await settleWithin(running, args.graceMs);
      await args.onTimeout(handle.elapsedMs());
      return args.timedOutOutcome();
    }

    if (settled.kind === "settled") return settled.value;
    if (settled.kind === "threw") throw settled.error;

    // Aborted on someone else's clock. The run being cancelled is not this
    // iteration's problem to report.
    const reason = args.runSignal?.reason;
    throw reason instanceof Error ? reason : RUN_CANCELLED_ERROR;
  } finally {
    handle.dispose();
    // The held promise may still reject after we stopped waiting on it;
    // without this the process sees an unhandled rejection.
    void running.catch(() => undefined);
  }
}

/** Resolves when `signal` aborts; never rejects. */
function whenAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

const executeTestCase = async (params: {
  admission?: SandboxWait["admission"];
  test: EvalTestCase;
  tools: ToolSet;
  selectedServers: string[];
  mcpClientManager: MCPClientManager;
  recorder: SuiteRunRecorder | null;
  inlineTests?: boolean;
  modelApiKeys?: Record<string, string>;
  orgModelConfig?: ResolvedOrgModelConfig;
  orgModelConfigTarget?: ResolveOrgModelConfigTarget;
  convexHttpUrl: string;
  convexAuthToken: RunBearer;
  convexClient: ConvexHttpClient;
  runBackend: EvalRunBackend;
  /** See {@link RunEvalSuiteOptions.createModel}. */
  createModel?: RunEvalSuiteOptions["createModel"];
  /** See {@link RunEvalSuiteOptions.iterationConcurrency}. */
  iterationConcurrency?: number;
  testCaseId?: string;
  suiteId?: string;
  runId: string | null;
  abortSignal?: AbortSignal;
  runLiveness?: RunLiveness;
  /** Lifecycle abort hook: an iteration timeout aborts the whole run through it. */
  abortRun?: (error: EvalRunStoppedError) => void;
  creditStop?: CreditStop;
  compareRunId?: string;
  /**
   * See {@link RunEvalSuiteOptions.committedQuickRunIterationIds}. When set,
   * attempt `i` runs on `committedIterationIds[i]`; the count must equal the
   * case's attempts, and no row is ever created here — a mismatch fails the
   * case before any model or tool call instead of creating an unpinned row.
   */
  committedIterationIds?: string[];
  /** Authoritative frozen host config id for a committed quick execution. */
  evalHostConfigId?: string;
  /**
   * Told the attempt index each time an attempt takes ownership of its
   * committed row (see `executeCommittedTestCase`). An entered attempt
   * finalizes its own row; the rest are settled by the wrapper.
   */
  onCommittedAttemptEntered?: (runIndex: number) => void;
  /** Rewrite-arm marker — see {@link RunEvalSuiteOptions.toolDescriptionOverride}. */
  toolDescriptionOverride?: ToolDescriptionOverrideMarker;
  /** Present ⇒ streaming mode: SSE events flow here and iterations run on the
   *  stream* runners. Absent ⇒ batch mode. */
  emit?: StreamEmit;
  /** Suite-level compat-runtime flag; forwarded to each iteration. */
  injectOpenAiCompat?: boolean;
  /** Host execution policy for metadata stamping. */
  hostPolicy?: HostExecutionPolicy;
  /** The run's frozen grading-engine position (see RunEvalSuiteOptions). */
  gradingMode?: GradingEngineMode;
  /** The run's frozen execution budgets (see RunEvalSuiteOptions). */
  budgets: ResolvedExecutionBudgets;
  managerSetupMs?: number;
  /** Pre-computed tool exposure signals for metadata stamping. */
  toolSignals?: ToolExposureSignals;
  setupSignals?: StageSetupSignals;
  setupSpans?: EvalTraceSpan[];
  setupAudit?: Record<string, unknown>;
  /** Raw suite hostConfig record. PR 4d — see RunIterationBaseParams. */
  suiteHostConfig?: Record<string, unknown> | null;
  harnessRuntimeVenue?: "local" | "hosted";
  /**
   * Run environment snapshot (servers + serverBindings). Consulted to resolve
   * pinned (`toolCall`) server references to a manager key — by the model-free
   * fork below and by both iteration paths' step handlers; the LLM path
   * receives its servers pre-resolved via `selectedServers`.
   */
  environment?: RunEvalSuiteOptions["config"]["environment"];
  /** The run's PROJECT ENVIRONMENT id (see RunEvalSuiteOptions) — the grant
   *  boundary a harness iteration's brokered credential check is scoped to. */
  projectEnvironmentId?: string;
  /** See {@link RunEvalSuiteOptions.projectEnvironmentUnresolvedReason}. */
  projectEnvironmentUnresolvedReason?: string;
  /** The run's frozen skills (see RunEvalSuiteOptions.pinnedSkillSource). */
  pinnedSkillSource?: PinnedSkillSource;
  /** The run's resolved Tasks seam — see RunIterationBaseParams.tasks. */
  tasks?: ToolTaskSeamOptions;
  toolPolicy?: EvalSuiteFileToolPolicy;
  toolAnnotations?: ToolAnnotationsLookup;
  toolPolicyWarnings?: string[];
  /** See {@link RunEvalSuiteOptions.benchmarkWriteGuard}. */
  benchmarkWriteGuard?: BenchmarkWriteGuard;
  /** See {@link RunEvalSuiteOptions.extraHeaders}. */
  extraHeaders?: Record<string, string>;
}) => {
  const {
    test,
    tools,
    selectedServers,
    mcpClientManager,
    recorder,
    inlineTests,
    modelApiKeys,
    orgModelConfig,
    orgModelConfigTarget,
    convexHttpUrl,
    convexAuthToken,
    convexClient,
    runBackend,
    createModel,
    iterationConcurrency,
    testCaseId: parentTestCaseId,
    suiteId,
    runId,
    abortSignal,
    runLiveness,
    abortRun,
    compareRunId,
    committedIterationIds,
    onCommittedAttemptEntered,
    toolDescriptionOverride,
    emit,
    injectOpenAiCompat,
    hostPolicy,
    gradingMode,
    budgets,
    toolSignals,
    managerSetupMs,
    setupSignals,
    setupSpans,
    setupAudit,
    suiteHostConfig,
    evalHostConfigId,
    harnessRuntimeVenue,
    environment,
    projectEnvironmentId,
    projectEnvironmentUnresolvedReason,
    pinnedSkillSource,
    tasks,
    toolPolicy,
    toolAnnotations,
    toolPolicyWarnings,
    benchmarkWriteGuard,
    extraHeaders,
  } = params;
  const testCaseId = test.testCaseId || parentTestCaseId;
  const streaming = emit != null;
  // Throws InvalidClientProfileError before any row is claimed, so the suite
  // run records it on the case's pending rows instead of stranding them.
  resolveBrowserHostCapabilities(suiteHostConfig, test.hostConfigOverride);
  /**
   * An ENVIRONMENT quick run's committed rows are checked against the attempt
   * count before anything runs: more attempts than committed rows would need a
   * row nobody reserved or pinned, fewer would leave committed rows unrun.
   */
  const assertCommittedAttempts = (attempts: number) => {
    if (committedIterationIds && committedIterationIds.length !== attempts) {
      throw new Error(
        `This quick run committed ${committedIterationIds.length} attempt(s) but the case asks for ${attempts}; it was not executed.`,
      );
    }
  };

  // Normalize legacy `widget_probe` rows into a single model-free pinned turn
  // so the unified engine sees one shape. No-op for already-pinned / prompt
  // cases.
  const normalizedTest = normalizeTestForPinnedTurns(test);

  // Run a single iteration under the per-iteration timeout + run-abort guards.
  // Bails immediately if the run was already stopped; on timeout it aborts the
  // whole run (via `abortRun`) and marks the row `timed_out`.
  const creditStop: CreditStop = params.creditStop ?? { exhausted: false };
  const runSingleIteration = async <T extends EvalIterationOutcome>(
    runner: (
      iterationSignal: AbortSignal,
      deadlineAt: number,
      onIterationStarted: (iterationId: string) => void,
      sandboxWait?: SandboxWait,
    ) => Promise<T>,
    precreatedIterationId: string | undefined,
    runIndex: number,
    timeoutTest: EvalTestCase = normalizedTest,
  ): Promise<T> => {
    if (abortSignal?.aborted) {
      const reason = abortSignal.reason;
      throw reason instanceof Error ? reason : RUN_CANCELLED_ERROR;
    }

    /**
     * The row this iteration claimed, as soon as it exists.
     *
     * `runIterationUnderBudget` stops WAITING on a cancelled iteration and
     * abandons its promise, so the runner's own cancel handling may never
     * produce a value here. Holding the id lets the stop be recorded anyway.
     */
    let startedIterationId = precreatedIterationId;
    const noteIterationStarted = (iterationId: string) => {
      startedIterationId = iterationId;
    };
    /** Persist the stop, once, on the way out. */
    const recordCancelledIteration = async () =>
      await markIterationStopped({
        runBackend,
        iterationId: startedIterationId,
        attemptId: startedIterationId
          ? params.recorder?.executionAttemptIdFor?.(startedIterationId)
          : undefined,
        abortSignal,
      });

    const runAndCheckCredits = async (
      signal: AbortSignal,
      deadline: number,
      clock: SandboxWait["clock"],
    ) => {
      const outcome = await withInputAnswerResolverScope(
        inputAnswerResolverOf(mcpClientManager),
        () => runner(signal, deadline, noteIterationStarted, params.admission ? {
          admission: params.admission,
          checkRun: runLiveness?.check,
          clock,
          client: convexClient,
          attemptIdFor: recorder?.executionAttemptIdFor,
          bearer: () => bearerNow(convexAuthToken),
        } : undefined),
      );
      if (outcome.creditsExhausted && !creditStop.exhausted) {
        creditStop.exhausted = true;
        creditStop.recovery = outcome.creditRecovery;
        logger.info("[evals] credits exhausted; remaining iterations skipped", {
          event: "evals.credits_exhausted",
          iterationId: startedIterationId,
        });
      }
      // The trial is per organization: every later iteration would be refused.
      if (outcome.nativeHarnessTrialRefusal && !creditStop.exhausted) {
        creditStop.exhausted = true;
        creditStop.note = `${outcome.nativeHarnessTrialRefusal} Completed results are saved; remaining iterations were skipped.`;
        logger.info(
          "[evals] native harness trial used up; remaining iterations skipped",
          {
            event: "evals.native_harness_trial_exhausted",
            iterationId: startedIterationId,
          },
        );
      }
      return outcome;
    };
    if (!isolatedIterationTimeoutEnabled()) {
      // Kill-switch path: the pre-isolation behaviour, kept verbatim for one
      // release. An iteration timeout aborts the WHOLE run and rejects, which
      // is the contract `evals-runner.test.ts` pinned before this change.
      try {
        return await runIterationUnderBudget({
          run: runAndCheckCredits,
          runSignal: abortSignal,
          unitTimeoutMs: budgets.unitTimeoutMs,
          graceMs: EVAL_ABORT_GRACE_MS,
          onTimeout: async () => {
            abortRun?.(iterationTimeoutError(budgets.unitTimeoutMs));
            await markIterationTimedOut({
              runBackend,
              runId,
              knownIterationId: startedIterationId,
              precreatedIterationId,
              attemptIdForIteration: (resolvedIterationId) =>
                params.recorder?.executionAttemptIdFor?.(resolvedIterationId),
              test: timeoutTest,
              runIndex,
              budgetMs: budgets.unitTimeoutMs,
            });
          },
          timedOutOutcome: () => {
            throw iterationTimeoutError(budgets.unitTimeoutMs);
          },
        });
      } catch (error) {
        if (isCancelUnwind(error, abortSignal)) {
          await recordCancelledIteration();
        }
        throw error;
      }
    }

    try {
      return await runIterationUnderBudget({
        run: runAndCheckCredits,
        runSignal: abortSignal,
        unitTimeoutMs: budgets.unitTimeoutMs,
        graceMs: EVAL_ABORT_GRACE_MS,
        onTimeout: async (elapsedMs) => {
          // NOTE: no `abortRun`. That is the change — one slow trial used to
          // kill every sibling trial in the run, discarding evidence that had
          // already been produced and turning an infrastructure event into a
          // run-level verdict of `timed_out`.
          await markIterationTimedOut({
            runBackend,
            runId,
            knownIterationId: startedIterationId,
            precreatedIterationId,
            attemptIdForIteration: (resolvedIterationId) =>
              params.recorder?.executionAttemptIdFor?.(resolvedIterationId),
            test: timeoutTest,
            runIndex,
            budgetMs: budgets.unitTimeoutMs,
            elapsedMs,
          });
        },
        // Resolve, never reject: the caller's `for (runIndex…)` loop has no
        // try/catch, so rejecting here strands this case's remaining iterations
        // as `pending` and blocks the run's terminal transition.
        timedOutOutcome: () =>
          ({
            evaluation: { passed: false },
            timedOut: true,
            ...(startedIterationId
              ? { iterationId: startedIterationId }
              : {}),
          }) as unknown as T,
      });
    } catch (error) {
      if (isCancelUnwind(error, abortSignal)) {
        await recordCancelledIteration();
      }
      throw error;
    }
  };

  // Pinned-only case (today's render check): no model turns at all. Run it
  // through the local AI-SDK engine, model-free — it skips all model/BYOK setup
  // and executes each pinned turn via runPinnedTurn. Never routes to a hosted
  // backend (there is no model to bill / drive). PR5: streams too — the local
  // driver's pinned branch synthesizes the SSE sequence via `onPinnedTurn`.
  if (
    normalizedTest.frozenRun ||
    !turnsNeedModel({
      caseType: normalizedTest.caseType,
      promptTurns: resolveEvalTestCase(normalizedTest).promptTurns,
      steps: normalizedTest.steps,
    })
  ) {
    const outcomes: EvalIterationOutcome[] = [];
    const pinnedRuns = Math.max(1, Math.floor(normalizedTest.runs || 1));
    assertCommittedAttempts(pinnedRuns);
    for (let runIndex = 0; runIndex < pinnedRuns; runIndex++) {
      if (abortSignal?.aborted) break;
      const committedIterationId = committedIterationIds?.[runIndex];
      onCommittedAttemptEntered?.(runIndex);
      const modelFreeParams = {
        test: normalizedTest,
        runIndex,
        ...(committedIterationId
          ? { precreatedIterationId: committedIterationId }
          : {}),
        budgets,
        tools,
        selectedServers,
        mcpClientManager,
        recorder,
        testCaseId,
        suiteId,
        // Unused when the case is model-free (caseNeedsModel === false), but
        // the param is required. A real id is never resolved.
        modelDefinition: {
          id: "pinned-only",
          provider: "none",
        } as unknown as ModelDefinition,
        modelApiKeys,
        orgModelConfig,
        orgModelConfigTarget,
        convexClient,
        runBackend,
        runId,
        abortSignal,
        convexAuthToken,
        // An agent step and the case's typed secrets read the project's
        // secrets through it.
        ...(projectEnvironmentId ? { projectEnvironmentId } : {}),
        ...(compareRunId ? { compareRunId } : {}),
        ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
        injectOpenAiCompat,
        hostPolicy,
        gradingMode,
        toolSignals,
        setupSignals,
        setupSpans,
        setupAudit,
        suiteHostConfig,
        evalHostConfigId,
        harnessRuntimeVenue,
        environment,
        pinnedSkillSource,
        ...(toolPolicy
          ? { toolPolicy, toolAnnotations, toolPolicyWarnings }
          : {}),
        ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
      };
      outcomes.push(
        await runSingleIteration(
          (iterationSignal, iterationDeadlineAt, onIterationStarted, sandboxWait) =>
            runLocalIteration({
              ...modelFreeParams,
              sandboxWait,
              // The ITERATION's signal, not the run's: this is what makes the
              // budget abort this trial's own work instead of merely ending
              // the wait for it.
              abortSignal: iterationSignal,
              iterationDeadlineAt,
              onIterationStarted,
              ...(streaming ? { emit: emit! } : {}),
            }),
          committedIterationId,
          runIndex,
          normalizedTest,
        ),
      );
    }
    return outcomes;
  }

  assertCommittedAttempts(test.runs);

  // THE HOST'S MODEL WINS on an external-account harness, exactly as it does on
  // the chat rails. Resolved here rather than at either iteration runner so
  // everything downstream of this line agrees on one model: the canonical id
  // below, the MCPJam-vs-BYOK split, the org-BYOK runtime lookup, the engine's
  // wire payload and what the iteration reports as the model it ran.
  //
  // Without it, admission and execution disagreed. Admission reads the host's
  // id and accepts a case whose own model is an ordinary one; execution then
  // carried that case model to `runAssistantTurn`, whose eligibility check saw
  // a non-sentinel on an external-account harness and refused a run it had
  // already admitted. A per-case model is normal in evals, so that refusal hit
  // legitimate Cursor suites.
  const caseModel = buildModelDefinition(test, {
    inlineTests,
    projectEnvironmentId,
    orgModelConfig,
    modelApiKeys,
    suiteHostConfig,
  });
  // Only an external-account host (Cursor) promotes its model, and its runtime
  // runs the case on the customer's own vendor account: neither MCPJam's spend
  // nor an org provider's. The org's key is checked at launch and at the box.
  // A caller-built model runs as built (see `RunEvalSuiteOptions.createModel`).
  const { modelDefinition: promotedModel, externalAccount } = createModel
    ? { modelDefinition: caseModel, externalAccount: false }
    : resolveEvalCaseModelDefinition({ hostConfig: suiteHostConfig, caseModel });
  // The case's saved selection decides the rail — unless the host promoted
  // its own runtime-chosen model, in which case the case's model (and so its
  // selection) describes nothing that runs.
  const selectionRoute =
    test.selection && !externalAccount && !createModel
      ? resolveEvalSelectionRoute({
          test,
          selection: test.selection,
          modelApiKeys,
          orgModelConfig,
          orgModelConfigTarget,
        })
      : undefined;
  // The same selection, sent to the backend as `modelSelection` so its
  // resolver re-checks it and records it as the requested selection (not
  // `legacy`): hosted on `/stream` (carrying its `fallback`), org on
  // `/stream/org` and `/stream/org/resolve` (carrying its `connectionRef`, which
  // the backend re-resolves before any key is decrypted). A `local` selection
  // is never sent. The backends that predate selections read request fields by
  // name and ignore this one, so it is sent unconditionally.
  const forwardedSelection = selectionRoute
    ? backendModelSelection(test.selection)
    : undefined;
  const hostedSelection =
    forwardedSelection?.source === "hosted" ? forwardedSelection : undefined;
  // A web client's case runs its own model on the project's web account; its
  // `account` selection carries the effort the turn sets in the chat.
  const accountSelection =
    externalAccount && test.selection?.source === "account" &&
    test.selection.modelId === String(caseModel.id)
      ? test.selection
      : undefined;
  const orgSelection =
    forwardedSelection?.source === "org" ? forwardedSelection : undefined;
  // A stored legacy selection (own key only) for the model that runs. Same
  // gate as `selectionRoute`: a promoted host model is not the case's.
  const legacySelection =
    !selectionRoute && !externalAccount
      ? routingSelectionForModel(test.legacySelection, caseModel)
      : undefined;
  // `hosted: false` on a legacy one, so every check downstream (harness
  // admission included) agrees it is not MCPJam-paid.
  const modelDefinition =
    selectionRoute?.modelDefinition ??
    withSelectionRouting(promotedModel, legacySelection);
  const resolvedModelId = selectionRoute
    ? selectionRoute.wireModelId
    : getCanonicalModelId(String(modelDefinition.id), modelDefinition.provider);
  // Who pays: the saved selection's rail; a legacy one is never `hosted`;
  // without either, today's hosted-list check on the canonical id
  // (`decideTurnRail` with no selection IS that check). Never MCPJam for an
  // external-account case, whatever the hosted list says.
  const isJamModel =
    !createModel &&
    !externalAccount &&
    (selectionRoute
      ? selectionRoute.rail === "hosted"
      : decideTurnRail({
          selection: legacySelection,
          model: {
            id: resolvedModelId,
            provider: modelDefinition.provider,
            hosted: modelDefinition.hosted,
          },
        }) === "hosted");
  // "Use your keys for all AI features": when the organization requires its
  // own provider keys, the case runs on an org connection through the
  // backend's `/stream/org` (cloud) route or not at all — never on MCPJam's
  // hosted `/stream`, never on a key on this machine, never on a local
  // runtime with an exported key (the backend exports none). A saved
  // selection was already refused above (`resolveEvalSelectionRoute`); this
  // covers the cases without one.
  const requireOrgKeys = !createModel && orgRequiresOwnKeys(orgModelConfig);
  if (requireOrgKeys && isJamModel) {
    throw orgKeysRequiredRefusal({ source: "hosted", model: resolvedModelId });
  }
  const orgByokRuntime =
    isJamModel ||
    externalAccount ||
    selectionRoute?.rail === "local" ||
    createModel
      ? undefined
      : await resolveOrgByokEvalRuntime({
          test,
          modelDefinition,
          modelApiKeys,
          orgModelConfig,
          orgModelConfigTarget,
          convexAuthToken,
          // Under the policy the request's own keys never divert a case off
          // the org connection either.
          ...(selectionRoute?.rail === "org" || requireOrgKeys
            ? { ignoreExplicitModelApiKeys: true }
            : {}),
          ...(orgSelection ? { modelSelection: orgSelection } : {}),
        });
  if (selectionRoute?.rail === "org" && !orgByokRuntime) {
    // Every reason the org path can be unavailable was refused above; this is
    // the belt to that brace — an org selection never falls through to the
    // local keys.
    throw new ModelResolutionRefusalError([
      {
        code: "credential_missing",
        reason: "the saved org connection cannot be resolved for this run",
      },
    ]);
  }
  if (requireOrgKeys && !externalAccount) {
    // Only the cloud org route remains: a local runtime, or no org route at
    // all (which would fall through to this machine's keys), is refused. The
    // connection itself must be one the backend calls eligible
    // (`policyEligibility` on its resolved row; a row without one fails
    // closed). The backend admits the same connections on `/stream/org`. An
    // external-account case runs on the org's vendor key, not a connection.
    if (orgByokRuntime?.kind !== "cloud") {
      throw orgKeysRequiredRefusal({
        rail: orgByokRuntime?.kind ?? "direct",
        provider: test.provider,
      });
    }
    const providerKey = orgByokRuntime.providerKey;
    const verdict = connectionPolicyEligibility(
      orgModelConfig?.providers.find((row) => row.providerKey === providerKey),
      true,
    );
    if (!verdict.eligible) {
      throw new ModelResolutionRefusalError([
        policyIneligibleRefusal(verdict, { providerKey }),
      ]);
    }
  }
  // Azure runs only a named deployment. A case without a saved org selection
  // (written as `{ model, provider }`, saved before selections, or a legacy
  // one) reaches `/stream/org` too, so the rule applies to the id it sends.
  // After the policy check, in `resolveLocalModelSelection`'s order. Skipped
  // only when the organization's config is known and has no Azure connection:
  // then the missing connection is the problem, as on the run sheet. A config
  // that failed to load is not that.
  const azureRefusal =
    orgByokRuntime?.kind === "cloud" &&
    (!orgModelConfig || hasAzureConnection(orgModelConfig.providers))
      ? azureDeploymentRefusal(orgByokRuntime.providerKey, {
          modelId: String(modelDefinition.id),
        })
      : undefined;
  if (azureRefusal) throw new ModelResolutionRefusalError([azureRefusal]);
  // The case's settings, resolved ONCE for every iteration below on the
  // route it takes (per-run override > saved selection > host defaults).
  // Legacy cases (no selection) keep the runners' own host/override rule.
  const effectiveSettings =
    selectionRoute && test.selection
      ? resolveEvalCaseSettings({
          test,
          selection: test.selection,
          modelDefinition,
          route: isJamModel
            ? "hosted"
            : orgByokRuntime?.kind === "cloud"
              ? "orgCloud"
              : "direct",
          suiteHostConfig,
          harnessRuntimeVenue,
        })
      : undefined;
  // A local-runtime org connection: the iteration writes its usage (and,
  // under a saved org selection, its execution record) back itself.
  const orgLocalUsage: EvalOrgLocalUsageContext | undefined =
    orgByokRuntime?.kind === "local"
      ? {
          projectId: orgByokRuntime.projectId,
          providerKey: orgByokRuntime.providerKey,
          ...(orgSelection ? { modelSelection: orgSelection } : {}),
        }
      : undefined;
  // A `local` selection runs on this request's own keys only — never on the
  // org's resolved config.
  const localOrgModelConfig =
    selectionRoute?.rail === "local" ? undefined : orgModelConfig;
  // MCPJam-paid models bill an org wallet; backend `/stream` rejects the
  // request without a projectId. Same target the org-BYOK path threads.
  const jamBillingTarget = isJamModel
    ? resolveOrgTargetForEval(test, orgModelConfigTarget)
    : undefined;

  // Mirrors `streamTestCase`: pre-create all N pending iteration rows for
  // quick-run paths with runs > 1 so the iteration history shows every row
  // immediately, not one-at-a-time as the loop progresses.
  const shouldPrecreateIterations =
    recorder == null &&
    runId == null &&
    test.runs > 1 &&
    // An environment quick run's rows are already committed.
    !committedIterationIds;
  const precreatedIterationIds: (string | undefined)[] = [];
  if (shouldPrecreateIterations) {
    const resolvedTestForPrecreate = resolveEvalTestCase(test);
    const resolvedStepsForPrecreate = resolveSteps(test);
    const precreatedAt = Date.now();
    for (let runIndex = 0; runIndex < test.runs; runIndex++) {
      try {
        const iterationParams = {
          namedHostId: hostPolicy?.namedHostId,
    ...(harnessRuntimeVenue === "local"
      ? { runtimeVenue: "local" as const, localHarnessId: localHarnessIdOf(harnessOfHostConfig(suiteHostConfig)) }
      : {}),
    testCaseId: test.testCaseId ?? testCaseId,
          testCaseSnapshot: {
            title: test.title,
            query: resolvedTestForPrecreate.query,
            provider: test.provider,
            model: test.model,
            runs: test.runs,
            expectedToolCalls: resolvedTestForPrecreate.expectedToolCalls,
            isNegativeTest: test.isNegativeTest,
            expectedOutput: resolvedTestForPrecreate.expectedOutput,
            ...(test.intent !== undefined ? { intent: test.intent } : {}),
            steps: resolvedStepsForPrecreate,
            advancedConfig: resolvedTestForPrecreate.advancedConfig,
            matchOptions: test.matchOptions,
            hostConfigOverride: test.hostConfigOverride,
          },
          iterationNumber: runIndex + 1,
          startedAt: precreatedAt,
        };
        const id = await createIterationDirectly(runBackend, iterationParams);
        precreatedIterationIds.push(id);
      } catch (error) {
        logger.warn(
          "[evals] Failed to precreate iteration row; falling back to per-loop create",
          {
            runIndex,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        precreatedIterationIds.push(undefined);
      }
    }
  }

  const runIteration = async (
    runIndex: number,
  ): Promise<EvalIterationOutcome | undefined> => {
    // A stopped run leaves this and every later committed attempt unentered;
    // `executeCommittedTestCase` settles their rows.
    if (committedIterationIds && abortSignal?.aborted) return undefined;
    onCommittedAttemptEntered?.(runIndex);
    if (creditStop.exhausted) {
      // Only untouched rows are skipped. Completed evidence remains intact.
      const iterationId = await findIterationIdForTimeout({
        runBackend,
        runId,
        test,
        runIndex,
        knownIterationId:
          committedIterationIds?.[runIndex] ?? precreatedIterationIds[runIndex],
      });
      if (iterationId) {
        await runBackend.updateIteration({
          iterationId,
          ...(recorder?.executionAttemptIdFor?.(iterationId)
            ? { attemptId: recorder.executionAttemptIdFor(iterationId) }
            : {}),
          status: "skipped",
          result: "failed",
          actualToolCalls: [],
          tokensUsed: 0,
          error: creditStop.note ?? creditStopNote(creditStop.recovery),
        });
      }
      return {
        evaluation: evaluateMultiTurnResults([], []),
        skipped: true,
        ...(iterationId ? { iterationId } : {}),
      };
    }
    const precreatedIterationId = committedIterationIds
      ? committedIterationIds[runIndex]
      : shouldPrecreateIterations
        ? precreatedIterationIds[runIndex]
        : undefined;
    // An external-account case runs the hosted iteration too, where its
    // harness turn takes the box; it carries no billing target or selection.
    // So does a headless run's real client on this machine (`headless.ts`).
    const headlessHarness = headlessLocalHarness() !== undefined &&
      harnessRuntimeVenue === "local" && Boolean(harnessOfHostConfig(suiteHostConfig));
    if (isJamModel || externalAccount || headlessHarness) {
      const backendParams = {
        test,
        runIndex,
        budgets,
        tools,
        selectedServers,
        ...(effectiveSettings ? { effectiveSettings } : {}),
        mcpClientManager,
        recorder,
        testCaseId,
        suiteId,
        convexHttpUrl,
        convexAuthToken,
        modelId: resolvedModelId,
        modelDefinition,
        ...(externalAccount
          ? { modelSource: "external-account" as const }
          : {}),
        extraBodyFields:
          jamBillingTarget || hostedSelection
            ? {
                ...(jamBillingTarget ?? {}),
                ...(hostedSelection ? { modelSelection: hostedSelection } : {}),
              }
            : undefined,
        ...(hostedSelection
          ? { modelSelection: hostedSelection }
          : accountSelection
            ? { modelSelection: accountSelection }
            : {}),
        ...(extraHeaders ? { extraHeaders } : {}),
        convexClient,
        runBackend,
        modelApiKeys,
        orgModelConfig,
        orgModelConfigTarget,
        runId,
        abortSignal,
        ...(runLiveness ? { runLiveness } : {}),
        compareRunId,
        ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
        precreatedIterationId,
        injectOpenAiCompat,
        hostPolicy,
        gradingMode,
        toolSignals,
        setupSignals,
        setupSpans,
        setupAudit,
        suiteHostConfig,
        evalHostConfigId,
        harnessRuntimeVenue,
        environment,
        // A `projectEnvironments` doc id, not the servers snapshot above and
        // not a sandbox image — see `RunIterationBaseParams`.
        ...(projectEnvironmentId ? { projectEnvironmentId } : {}),
        ...(projectEnvironmentUnresolvedReason
          ? { projectEnvironmentUnresolvedReason }
          : {}),
        pinnedSkillSource,
        // The run's Tasks seam. Hosted-only: it exists so the HARNESS turn can
        // rebuild its MCP tools under the same seam the emulated tool set was
        // already built with (`getEvalToolsForAiSdkOrThrow`).
        ...(tasks ? { tasks } : {}),
        ...(toolPolicy
          ? { toolPolicy, toolAnnotations, toolPolicyWarnings }
          : {}),
        ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
      };
      const iterationOutcome = await runSingleIteration(
        (iterationSignal, iterationDeadlineAt, onIterationStarted, sandboxWait) =>
          runHostedIteration({
            ...backendParams,
            managerSetupMs,
            sandboxWait,
            abortSignal: iterationSignal,
            iterationDeadlineAt,
            onIterationStarted,
            ...(streaming ? { emit: emit! } : {}),
          }),
        precreatedIterationId,
        runIndex,
        test,
      );
      return iterationOutcome;
    }

    if (orgByokRuntime?.kind === "cloud") {
      const backendParams = {
        test,
        runIndex,
        budgets,
        tools,
        selectedServers,
        ...(effectiveSettings ? { effectiveSettings } : {}),
        mcpClientManager,
        recorder,
        testCaseId,
        suiteId,
        convexHttpUrl,
        convexAuthToken,
        modelId: String(modelDefinition.id),
        modelDefinition,
        endpointPath: "/stream/org" as const,
        extraBodyFields: {
          providerKey: orgByokRuntime.providerKey,
          ...orgByokRuntime.target,
          ...(orgSelection ? { modelSelection: orgSelection } : {}),
        },
        ...(orgSelection ? { modelSelection: orgSelection } : {}),
        ...(extraHeaders ? { extraHeaders } : {}),
        convexClient,
        runBackend,
        modelApiKeys,
        orgModelConfig,
        orgModelConfigTarget,
        runId,
        abortSignal,
        ...(runLiveness ? { runLiveness } : {}),
        compareRunId,
        ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
        precreatedIterationId,
        injectOpenAiCompat,
        hostPolicy,
        gradingMode,
        toolSignals,
        setupSignals,
        setupSpans,
        setupAudit,
        suiteHostConfig,
        evalHostConfigId,
        harnessRuntimeVenue,
        environment,
        // A `projectEnvironments` doc id, not the servers snapshot above and
        // not a sandbox image — see `RunIterationBaseParams`.
        ...(projectEnvironmentId ? { projectEnvironmentId } : {}),
        ...(projectEnvironmentUnresolvedReason
          ? { projectEnvironmentUnresolvedReason }
          : {}),
        pinnedSkillSource,
        // The run's Tasks seam. Hosted-only: it exists so the HARNESS turn can
        // rebuild its MCP tools under the same seam the emulated tool set was
        // already built with (`getEvalToolsForAiSdkOrThrow`).
        ...(tasks ? { tasks } : {}),
        ...(toolPolicy
          ? { toolPolicy, toolAnnotations, toolPolicyWarnings }
          : {}),
        ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
      };
      const iterationOutcome = await runSingleIteration(
        (iterationSignal, iterationDeadlineAt, onIterationStarted, sandboxWait) =>
          runHostedIteration({
            ...backendParams,
            managerSetupMs,
            sandboxWait,
            abortSignal: iterationSignal,
            iterationDeadlineAt,
            onIterationStarted,
            ...(streaming ? { emit: emit! } : {}),
          }),
        precreatedIterationId,
        runIndex,
        test,
      );
      return iterationOutcome;
    }

    const localParams = {
      test,
      runIndex,
      budgets,
      tools,
      selectedServers,
      ...(effectiveSettings ? { effectiveSettings } : {}),
      ...(orgLocalUsage ? { orgLocalUsage } : {}),
      mcpClientManager,
      recorder,
      testCaseId,
      suiteId,
      modelDefinition,
      modelApiKeys,
      orgModelConfig:
        orgByokRuntime?.kind === "local"
          ? orgByokRuntime.orgModelConfig
          : localOrgModelConfig,
      orgModelConfigTarget,
      convexClient,
      runBackend,
      ...(createModel ? { createModel } : {}),
      runId,
      abortSignal,
      compareRunId,
      ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
      precreatedIterationId,
      injectOpenAiCompat,
      hostPolicy,
      gradingMode,
      toolSignals,
      setupSignals,
      setupSpans,
      setupAudit,
      suiteHostConfig,
      evalHostConfigId,
      harnessRuntimeVenue,
      // `environment` resolves a pinned turn's server (local hybrids); harmless
      // for prompt-only cases.
      environment,
      ...(projectEnvironmentId ? { projectEnvironmentId } : {}),
      convexAuthToken,
      pinnedSkillSource,
      ...(toolPolicy
        ? { toolPolicy, toolAnnotations, toolPolicyWarnings }
        : {}),
      ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
    };
    const iterationOutcome = await runSingleIteration(
      (iterationSignal, iterationDeadlineAt, onIterationStarted, sandboxWait) =>
        runLocalIteration({
          ...localParams,
          sandboxWait,
          abortSignal: iterationSignal,
          iterationDeadlineAt,
          onIterationStarted,
          ...(streaming ? { emit: emit! } : {}),
        }),
      precreatedIterationId,
      runIndex,
      test,
    );
    return iterationOutcome;
  };

  return runIterationPool(
    test.runs,
    iterationConcurrencyFor({
      ...(iterationConcurrency
        ? {
            env: {
              MCPJAM_EVAL_ITERATION_CONCURRENCY: String(iterationConcurrency),
            },
          }
        : {}),
      codeGrading: recorder?.codeGrading,
      hosted: HOSTED_MODE,
      streaming,
      harness: harnessOfHostConfig(suiteHostConfig),
      harnessRuntimeVenue,
      suiteHostConfig,
      environment,
      runId,
    }),
    runIteration,
  );
};

/**
 * `executeTestCase` for an ENVIRONMENT quick run's committed rows: every
 * committed row whose attempt never took ownership of it is finalized, so
 * none is left running. A run that was stopped first finalizes it as stopped;
 * a setup failure (the model setup threw, the attempt count did not match)
 * finalizes it `setup_failed` with the error, never as a user cancel. An
 * attempt that DID take its row finalizes it itself (outcome, timeout or
 * cancel), and is never touched here, so this cannot race a legitimate
 * finalize.
 */
async function executeCommittedTestCase(
  params: Parameters<typeof executeTestCase>[0],
): ReturnType<typeof executeTestCase> {
  const committed = params.committedIterationIds;
  if (!committed) return executeTestCase(params);
  const entered = new Set<number>();
  let failure: { error: unknown } | undefined;
  try {
    return await executeTestCase({
      ...params,
      onCommittedAttemptEntered: (runIndex) => entered.add(runIndex),
    });
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    const unentered = committed.filter((_, index) => !entered.has(index));
    if (failure && !params.abortSignal?.aborted) {
      await failCommittedQuickRun(
        params.convexClient,
        unentered,
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error),
      );
    } else {
      for (const iterationId of unentered) {
        await markIterationStopped({
          runBackend: params.runBackend,
          iterationId,
          attemptId: params.recorder?.executionAttemptIdFor?.(iterationId),
          abortSignal: params.abortSignal,
        });
      }
    }
  }
}

// Thin batch wrapper (no `emit`) — preserves the call site in
// `runEvalSuiteWithAiSdk` and tests with zero churn.
const runTestCase = (
  params: Omit<Parameters<typeof executeTestCase>[0], "emit">,
) => params.harnessRuntimeVenue === "local"
  ? withLocalHarnessSlot(() => executeCommittedTestCase(params), params.abortSignal)
  : executeCommittedTestCase(params);

export const runEvalSuiteWithAiSdk = async ({
  mode,
  gradingMode,
  executionBudgets,
  caseJobKey,
  suiteId,
  runId,
  evalHostConfigId,
  committedQuickRunIterationIds,
  config,
  inlineTests,
  modelApiKeys,
  orgModelConfig,
  orgModelConfigTarget,
  convexClient,
  runBackend: providedRunBackend,
  createModel,
  iterationConcurrency,
  abortSignal: callerSignal,
  convexHttpUrl,
  convexAuthToken,
  mcpClientManager,
  accountManagerForCase,
  recorder: providedRecorder,
  testCaseId,
  compareRunId,
  toolDescriptionOverride: toolDescriptionOverrideRaw,
  suiteInjectOpenAiCompat,
  hostExecutionPolicy,
  suiteHostConfig,
  harnessRuntimeVenue: requestedHarnessRuntimeVenue,
  projectEnvironmentId,
  projectEnvironmentUnresolvedReason,
  pinnedSkillSource,
  toolPolicy,
  benchmarkWriteGuard,
  extraHeaders,
}: RunEvalSuiteOptions): Promise<RunEvalSuiteWithAiSdkResult | undefined> => {
  // One resolution for the whole run. When the launch response carried frozen
  // budgets we consume them verbatim — they are the decision, already made,
  // against the platform ceilings; org ceilings apply once the backend
  // freezes them. Without a frozen snapshot, resolve `{ authored: undefined }`,
  // which yields
  // the platform defaults byte-for-byte. Same code path either way; the only
  // difference is which rung each field came from.
  const budgets: ResolvedExecutionBudgets =
    executionBudgets ?? defaultEvalExecutionBudgets();
  const runBackend = providedRunBackend ?? convexRunBackend(convexClient);
  // Resolved inside the setup `try` below: a refused or unreadable override
  // is a run-setup failure, and the catch there is what marks the precreated
  // iteration rows failed. Thrown out here, the run would go `failed` while
  // its rows stayed `pending`.
  let toolDescriptionOverride: ToolDescriptionOverrideMarker | undefined;
  let descriptionOverrides: Record<string, string> | undefined;
  const injectOpenAiCompat = suiteInjectOpenAiCompat === true;
  const tests: EvalTestCase[] = mode === "frozen"
    ? (config.tests ?? []).map((test) => freezeEvalCase(test, resolveSteps(test), suiteHostConfig))
    : config.tests ?? [];
  const serverIds = resolveConfiguredServerIds({
    environment: config.environment,
    mcpClientManager,
  });

  if (!tests.length) {
    throw new Error("No tests supplied for eval run");
  }
  if (committedQuickRunIterationIds && (runId !== null || tests.length !== 1)) {
    // Committed rows belong to ONE quick-run case; anything else is a caller
    // bug, refused before a single attempt runs.
    throw new Error(
      "Committed quick-run iterations apply to a single-case quick run only",
    );
  }

  if (
    toolPolicy?.mode === "readOnly" &&
    typeof (
      config.environment as { computerEnvironmentId?: unknown } | undefined
    )?.computerEnvironmentId === "string"
  ) {
    logger.warn(
      "[evals] readOnly tool policy does not restrict the sandbox bash tool",
      { suiteId },
    );
  }

  // For quick runs (runId === null), we don't need a recorder
  const recorder =
    runId === null
      ? null
      : (providedRecorder ??
        createSuiteRunRecorder({
          convexClient,
          suiteId,
          runId,
        }));

  const summary = {
    total: 0,
    passed: 0,
    failed: 0,
    policyBlockedIterations: 0,
  };

  // Create AbortController to cancel in-flight requests. Created BEFORE the
  // task seam below so an `await`-mode task drive shares the run's signal —
  // a cancelled or timed-out run must stop waiting on an in-flight task
  // instead of polling it until the driver's own timeout.
  const abortController = new AbortController();
  // Abort the whole run with a reason (cancel vs timeout). The reason rides on
  // the AbortSignal so iteration runners and the catch below can distinguish
  // user-cancel from a hard timeout.
  const abortRun = (error: EvalRunStoppedError) => {
    if (!abortController.signal.aborted) {
      abortController.abort(error);
    }
  };
  if (callerSignal?.aborted) abortRun(RUN_CANCELLED_ERROR);
  callerSignal?.addEventListener("abort", () => abortRun(RUN_CANCELLED_ERROR), { once: true });

  const resolveEvalTasks = (manager: MCPClientManager) => {
    const evalInputAnswers = inputAnswerResolverOf(manager);
    return resolveToolTaskSeam({
    tasksPolicy: readTasksPolicy(
      (suiteHostConfig ?? undefined) as Parameters<typeof readTasksPolicy>[0],
    ),
    surface: "eval",
    // Driver `timeoutMs` stays at its default — the task drive nests under
    // the run timeout, which aborts through this same signal.
    await: {
      signal: abortController.signal,
      // A task that asks gets the case's replies, through the same resolver
      // the connection's callback and collector use.
      ...(evalInputAnswers
        ? {
            input: {
              declaredCapabilities: { elicitation: { form: {} } },
              handlers: evalInputAnswers.taskHandlers,
            },
          }
        : {}),
    },
    });
  };

  const runSetupStartedAt = Date.now();
  // EFTW-90: run setup and cleanup; set once the cases are about to start.
  let runPhases: RunPhaseContext | undefined;
  const setupObserver = createRunSetupObserver({
    expectedServerIds: serverIds,
    convexHttpUrl,
    // Labels only; challenge evidence belongs to the failing operation.
    context: (serverId) => ({
      serverLabel: getServerLabelForEvalError(serverId, config.environment),
    }),
    spanFields: (serverId, seen) => setupSpanFields(mcpClientManager, serverId, seen),
  });
  try {
    // Skill preparation queries dispatch before the first hosted turn.
    if (recorder?.benchmarkJourney) {
      reviewedJourneyProject(
        recorder.benchmarkJourney,
        orgModelConfigTarget && ("projectId" in orgModelConfigTarget ? orgModelConfigTarget.projectId : null),
        ...tests.map((test) => "projectId" in test ? test.projectId : undefined),
      );
    }
    // Inside the setup `try`: reading a job token whose renewal was refused
    // throws, and the catch below is what marks the precreated rows failed.
    const harnessRuntimeVenue = requestedHarnessRuntimeVenue ??
      (await shouldUseLocalHarness(harnessOfHostConfig(suiteHostConfig), bearerNow(convexAuthToken),
        orgModelConfigTarget && "projectId" in orgModelConfigTarget ? orgModelConfigTarget.projectId : undefined,
        { scope: "unattended" }) ? "local" : "hosted");
    toolDescriptionOverride = readToolDescriptionOverrideMarker(
      toolDescriptionOverrideRaw,
    );
    descriptionOverrides = descriptionOverridesFromMarker(
      toolDescriptionOverride,
    );
    throwIfDescriptionOverrideOnHarness(
      toolDescriptionOverride,
      harnessOfHostConfig(suiteHostConfig),
    );

    const prepareManager = async (
      manager: MCPClientManager,
      observer: RunSetupObserver,
    ) => {
      const managerStartedAt = Date.now();
      const evalTasksSeam = resolveEvalTasks(manager);
      let resolvedToolPolicyWarnings: string[] | undefined;
      // When a host policy is present we need the full tool set (including
      // app-only) so `applyVisibilityPolicyAndCountSignals` can:
      //   1. Count `toolsTotalBefore` honestly, and
      //   2. Keep app-only tools when the host opted out of visibility filtering.
      // Without this, getToolsForAiSdk pre-strips app-only tools and the policy
      // sees a partial set — drops are reported as 0 even when tools were hidden.
      const tools = await withinStartup(startupDeadline(managerStartedAt), harnessOfHostConfig(suiteHostConfig),
        serverIds.map(id => readinessLabel(manager, id, config.environment)), () => getEvalToolsForAiSdkOrThrow({
        mcpClientManager: manager,
        serverIds,
        includeAppOnly: Boolean(hostExecutionPolicy),
        modelVisibleMcpToolResults:
          hostExecutionPolicy?.modelVisibleMcpToolResults,
        // Host-only, and deliberately NOT read through `pickField`: an eval's
        // per-case `advancedConfig` runs at `override-wins`, and a case must not
        // be able to switch tasks on for a suite whose host said off.
        ...(evalTasksSeam ? { tasks: evalTasksSeam } : {}),
        environment: config.environment,
        setupObserver: observer,
        ...(descriptionOverrides
          ? { toolDescriptionOverrides: descriptionOverrides }
          : {}),
      }));
      const toolAnnotations: ToolAnnotationsLookup = new Map();
      if (toolPolicy) {
        const uncachedServerIds = serverIds.filter(
          (serverId) => !manager.hasCachedToolAnnotations(serverId),
        );
        if (uncachedServerIds.length > 0) {
          throw new WebRouteError(
            400,
            ErrorCode.VALIDATION_ERROR,
            `TOOL_POLICY_ANNOTATIONS_UNAVAILABLE: tool policy requires a populated annotation cache for every selected server; missing ${uncachedServerIds.join(
              ", ",
            )}.`,
            {
              reason: "TOOL_POLICY_ANNOTATIONS_UNAVAILABLE",
              serverIds: uncachedServerIds,
            },
          );
        }
        try {
          const availableToolNames = new Set([
            ...Object.keys(tools),
            "computer",
            "finish_widget",
            EVAL_BASH_TOOL_NAME,
            "widget_tools", "widget_call_tool",
          ]);
          resolvedToolPolicyWarnings = validateToolPolicyNames({
            policy: toolPolicy,
            availableToolNames,
            // Bare names must still match at launch; only view: names are deferred.
            deferredToolNames: [...SKILL_TOOL_NAMES, ...MCP_RESOURCE_TOOL_NAMES, ...META_TOOL_NAMES, ...deferredViewToolPolicyNames(toolPolicy)],
          });
        } catch (error) {
          if (error instanceof UnmatchedToolPolicyNameError) {
            throw new WebRouteError(
              400,
              ErrorCode.VALIDATION_ERROR,
              error.message,
              { reason: "TOOL_POLICY_INVALID" },
            );
          }
          throw error;
        }
        for (const serverId of serverIds) {
          for (const [toolName, annotations] of Object.entries(
            manager.getAllToolAnnotations(serverId),
          )) {
            toolAnnotations.set(
              toolAnnotationsKey(serverId, toolName),
              annotations,
            );
          }
        }
      }

      // Apply visibility filtering when a host policy is present. The filter
      // mutates `tools` in place (same as prepareChatV2) so downstream iteration
      // runners see the post-filter set.
      const resolvedToolSignals = hostExecutionPolicy
        ? applyVisibilityPolicyAndCountSignals(
            tools as Record<string, unknown>,
            manager,
            hostExecutionPolicy,
          )
        : undefined;
      if (descriptionOverrides) {
        const overridden = applyDescriptionOverridesToToolSet(
          tools,
          descriptionOverrides,
        );
        if (resolvedToolSignals && overridden > 0) {
          resolvedToolSignals.toolsDescriptionOverridden = overridden;
        }
      }
      const resolvedSetupSignals = observer.buildSignals();
      const resolvedSetupSpans =
        observer.buildSyntheticSpans(runSetupStartedAt);
      const resolvedSetupAudit = observer.buildAuditMetadata();

      return {
        tools,
        evalTasksSeam,
        managerSetupMs: Date.now() - managerStartedAt,
        toolAnnotations,
        resolvedToolPolicyWarnings,
        resolvedToolSignals,
        resolvedSetupSignals,
        resolvedSetupSpans,
        resolvedSetupAudit,
      };
    };
    const baseManager = (test: EvalTestCase) =>
      accountManagerForCase?.(test.testCaseId ?? testCaseId) ?? mcpClientManager;
    // An agent step answers the questions no saved reply fits, so its case
    // needs a connection that can be asked, even with no saved replies.
    const needsReplyConnection = (test: EvalTestCase, base: MCPClientManager) =>
      serverIds.length > 0 &&
      Boolean(test.inputAnswers?.length || test.steps?.some(isAgentStep)) &&
      !inputAnswerResolverOf(base);
    const setupFor = (manager: MCPClientManager) => prepareManager(
      manager,
      manager === mcpClientManager ? setupObserver : createRunSetupObserver({
        expectedServerIds: serverIds,
        convexHttpUrl,
        context: (serverId) => ({
          serverLabel: getServerLabelForEvalError(serverId, config.environment),
        }),
        spanFields: (serverId, seen) => setupSpanFields(manager, serverId, seen),
      }),
    );
    const managerSetups = new Map<MCPClientManager, Awaited<ReturnType<typeof prepareManager>>>();
    for (const test of tests) {
      // A refused case runs nothing, so its servers must not fail the run.
      if (test.frozenRun?.refusal) continue;
      const base = baseManager(test);
      if (!needsReplyConnection(test, base) && !managerSetups.has(base)) {
        managerSetups.set(base, await setupFor(base));
      }
    }

    // Note: Iterations are now pre-created in startSuiteRunWithRecorder
    // This code is no longer needed as precreateIterationsForRun is called there

    // Scope retries to the authorized run, never to caller-supplied config.
    let sandboxOrganizationId: string | undefined;
    if (runId !== null) {
      const currentRun = await runBackend.readRun({ runId });

      if (typeof currentRun?.organizationId === "string") {
        sandboxOrganizationId = currentRun.organizationId;
      }
      if (currentRun?.status === "cancelled") {
        if (recorder) {
          await recorder.finalize({
            status: "cancelled",
            notes: "Run cancelled by user",
          });
        }
        return undefined;
      }
    }

    const controls = new AbortController();
    let stopRunDeadline: (() => void) | undefined;

    // One read of the run's status. User cancellation, or a `timed_out`
    // status set elsewhere (e.g. a sibling worker), aborts the run and rejects.
    const stopForRunState = (currentRun: any) => {
      if (currentRun?.status === "cancelled") {
        abortRun(RUN_CANCELLED_ERROR);
        throw RUN_CANCELLED_ERROR;
      }
      if (currentRun?.status === "timed_out") {
        const stop = runTimeoutError(budgets.runTimeoutMs);
        abortRun(stop);
        throw stop;
      }
    };
    const stopIfDeleted = (error: unknown) => {
      if (isRunDeletedError(error)) {
        abortRun(RUN_CANCELLED_ERROR);
        throw RUN_CANCELLED_ERROR;
      }
    };
    const readRunState = async (): Promise<boolean> => {
      if (runId === null) return true;
      // An iteration write already learned the run or its suite is gone.
      if (recorder?.isRunDeleted?.()) {
        abortRun(RUN_CANCELLED_ERROR);
        throw RUN_CANCELLED_ERROR;
      }
      try {
        stopForRunState(
          await runBackend.readRun({ runId }),
        );
        return true;
      } catch (error) {
        if (isEvalRunStoppedError(error)) {
          throw error;
        }
        stopIfDeleted(error);
        // Production masks a missing run as a bare "Server Error", which
        // must never cancel a run on its own (an outage looks the same).
        // Ask once more naming the suite: a backend that can tell a
        // purged run from a stranger's answers that readably. An older
        // backend rejects the extra argument; that failure is ignored.
        try {
          stopForRunState(
            await runBackend.readRun({ runId, suiteId }),
          );
          return true;
        } catch (retryError) {
          if (isEvalRunStoppedError(retryError)) {
            throw retryError;
          }
          stopIfDeleted(retryError);
          return false;
        }
      }
    };
    // Quick runs can't be cancelled, so they have no run to read.
    const runLiveness =
      runId === null ? undefined : createRunLiveness(readRunState);

    // Run tests in parallel, but cap concurrent render checks: each
    // `widget_probe` case launches a headless Chromium, so an all-render-check
    // monitoring suite would otherwise spawn one browser per case at once and
    // exhaust the worker. LLM-only cases are network-bound and stay unbounded.
    // The limiter releases a slot when each case settles, so it can't leak.
    const renderCheckLimit = createConcurrencyLimiter(
      MAX_CONCURRENT_RENDER_CHECKS,
    );
    if (recorder?.beginExecutionAttempt) {
      const modelIdentifiers = Array.from(
        new Map(
          tests
            .filter(
              (test) =>
                !isPinnedOnly({
                  caseType: test.caseType,
                  promptTurns: resolveEvalTestCase(test).promptTurns,
                  steps: test.steps,
                }),
            )
            .map((test) => {
              const caseModel = buildModelDefinition(test, {
                inlineTests,
                projectEnvironmentId,
                orgModelConfig,
                modelApiKeys,
                suiteHostConfig,
              });
              // A caller-built model runs as built, so the attempt names it.
              const { modelDefinition } = createModel
                ? { modelDefinition: caseModel }
                : resolveEvalCaseModelDefinition({ hostConfig: suiteHostConfig, caseModel });
              const provider = modelDefinition.provider;
              const model = getCanonicalModelId(
                String(modelDefinition.id),
                provider,
              );
              return [
                `${provider}\u0000${model}`,
                { provider, model },
              ] as const;
            }),
        ).values(),
      );
      await recorder.beginExecutionAttempt({
        caseCount: tests.length,
        // Cases may configure different repeat counts. This is the total
        // number of iteration rows expected for the whole attempt.
        repetitionCount: tests.reduce((sum, test) => sum + (test.runs || 1), 0),
        renderConcurrencyLimit: MAX_CONCURRENT_RENDER_CHECKS,
        modelIdentifiers,
      });
    }
    const creditStop: CreditStop = { exhausted: false };
    const replyConnectionLimit = createConcurrencyLimiter(MAX_CONCURRENT_RENDER_CHECKS);
    const runWithManager = (
      test: EvalTestCase,
      manager: MCPClientManager,
      setup: Awaited<ReturnType<typeof prepareManager>>,
    ) => {
      const {
        tools,
        evalTasksSeam,
        toolAnnotations,
        resolvedToolPolicyWarnings,
        resolvedToolSignals,
        resolvedSetupSignals,
        resolvedSetupSpans,
        resolvedSetupAudit,
      } = setup;
      return runTestCase({
        ...(runId
          ? { admission: caseAdmission(caseLane, sandboxOrganizationId) }
          : {}),
        test,
        managerSetupMs: setup.managerSetupMs,
        budgets,
        tools,
        selectedServers: serverIds,
        mcpClientManager: manager,
        recorder,
        inlineTests,
        modelApiKeys,
        orgModelConfig,
        orgModelConfigTarget,
        convexHttpUrl,
        convexAuthToken,
        convexClient,
        runBackend,
        ...(createModel ? { createModel } : {}),
        ...(iterationConcurrency ? { iterationConcurrency } : {}),
        testCaseId,
        compareRunId,
        ...(committedQuickRunIterationIds
          ? { committedIterationIds: committedQuickRunIterationIds }
          : {}),
        ...(toolDescriptionOverride ? { toolDescriptionOverride } : {}),
        suiteId,
        runId,
        abortSignal: abortController.signal,
        ...(runLiveness ? { runLiveness } : {}),
        abortRun,
        creditStop,
        injectOpenAiCompat,
        hostPolicy: hostExecutionPolicy,
        ...(gradingMode ? { gradingMode } : {}),
        toolSignals: resolvedToolSignals,
        ...(resolvedSetupSignals ? { setupSignals: resolvedSetupSignals } : {}),
        ...(resolvedSetupSpans.length
          ? { setupSpans: resolvedSetupSpans }
          : {}),
        ...(resolvedSetupAudit ? { setupAudit: resolvedSetupAudit } : {}),
        suiteHostConfig,
        ...(evalHostConfigId ? { evalHostConfigId } : {}),
        harnessRuntimeVenue,
        environment: config.environment,
        // The run's PROJECT ENVIRONMENT id — unrelated to `config.environment`
        // above (a servers snapshot) despite the shared word.
        ...(projectEnvironmentId ? { projectEnvironmentId } : {}),
        ...(projectEnvironmentUnresolvedReason
          ? { projectEnvironmentUnresolvedReason }
          : {}),
        ...(toolPolicy
          ? {
              toolPolicy,
              toolAnnotations,
              toolPolicyWarnings: resolvedToolPolicyWarnings,
            }
          : {}),
        ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
        ...(pinnedSkillSource ? { pinnedSkillSource } : {}),
        // The run's ONE Tasks seam — the same object `getEvalToolsForAiSdkOrThrow`
        // built the emulated tool set with, so the harness (which rebuilds its
        // own MCP tools) cannot end up on a different row of the policy matrix.
        // Never re-resolved downstream: its `await` driver is bound to THIS
        // run's abort signal.
        ...(evalTasksSeam ? { tasks: evalTasksSeam } : {}),
        ...(extraHeaders ? { extraHeaders } : {}),
      });
    };
    const runOne = async (test: EvalTestCase) => {
      // No attempt takes a refused case's committed quick-run rows, so they
      // are settled here; a suite run's rows are settled from the refusal.
      const refusal = test.frozenRun?.refusal;
      if (refusal && committedQuickRunIterationIds) {
        await failCommittedQuickRun(convexClient, committedQuickRunIterationIds, refusal);
      }
      assertFrozenRunnable(test);
      const base = baseManager(test);
      const setup = managerSetups.get(base);
      // The launch slot is taken last, after this run's own gates, so a case
      // blocked by its own run never holds a slot another run could use.
      const admit = <T>(work: () => Promise<T>) =>
        caseLane.admit(work, abortController.signal);
      if (!needsReplyConnection(test, base) && setup)
        return admit(() => runWithManager(test, base, setup));
      return replyConnectionLimit(() => admit(async () => {
        abortController.signal.throwIfAborted();
        let manager: MCPClientManager | undefined;
        try {
          let replySetup: Awaited<ReturnType<typeof prepareManager>>;
          try {
            // OpenAI forms too, where this run's client answers them itself.
            const pluginForms = await evalPluginForms(bearerNow(convexAuthToken), workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride));
            manager = await openInputAnswerConnection(base, test.inputAnswers ?? [], serverIds, pluginForms);
            abortController.signal.throwIfAborted();
            replySetup = await setupFor(manager);
          } catch (cause) {
            abortController.signal.throwIfAborted();
            if (cause instanceof ServerNotConnected) throw cause;
            throw new SavedReplyConnectionError(
              "MCPJam couldn't connect with this case's saved replies. Check the case's servers and try again.",
              { cause },
            );
          }
          return await runWithManager(test, manager, replySetup);
        } finally {
          await manager?.disconnectAllServers().catch(() => {
            logger.warn("[evals] Could not close a saved-reply connection", { runId });
          });
        }
      }));
    };
    // A web client's account runs one turn per server at a time (a second
    // is refused as turn_running), so its cases take turns.
    const harness = harnessOfHostConfig(suiteHostConfig);
    const caseLimit = isWebClientRuntimeId(harness)
      ? createConcurrencyLimiter(1)
      : undefined;
    const sandboxLimit = sandboxCaseLimiter({
      runId,
      maxConcurrentCases: budgets.maxConcurrentCases,
      harness,
      harnessRuntimeVenue,
      suiteHostConfig,
      environment: config.environment,
      codeGrading: recorder?.codeGrading,
    });
    const startCase = (test: EvalTestCase) =>
      sandboxLimit
        ? sandboxLimit(() => runOne(test), abortController.signal)
        : runOne(test);
    // Pinned turns never boot an agent box, but their phases can use one.
    const startRenderCheck =
      recorder?.codeGrading && hasIterationPhases(recorder.codeGrading)
        ? startCase
        : runOne;
    runPhases = runPhaseContext({
      config: recorder?.codeGrading,
      runId,
      convexClient,
      bearer: () => bearerNow(convexAuthToken),
      signal: abortController.signal,
    });
    await runRunSetupOrThrow(runPhases);
    // `runOne` takes this launch-wide slot inside this run's own gates.
    const caseLane = joinCaseJob({
      jobKey: runId === null ? undefined : caseJobKey,
      limit: budgets.maxConcurrentCases,
    });
    const testPromises = tests.map((test) =>
      // Cap concurrent headless browsers for every model-free render check
      // (legacy widget_probe OR a unified case whose turns are all pinned),
      // not just the legacy discriminator — otherwise a monitoring suite of
      // new pinned-only cases launches one Chromium per case at once.
      isPinnedOnly({
        caseType: test.caseType,
        promptTurns: resolveEvalTestCase(test).promptTurns,
        steps: test.steps,
      })
        ? renderCheckLimit(() => startRenderCheck(test), abortController.signal)
        : caseLimit
          ? caseLimit(() => startCase(test), abortController.signal)
          : startCase(test),
    );

    // Poll the run status: user cancellation, or a `timed_out` status set
    // elsewhere (e.g. a sibling worker), both abort the run with a reason.
    const createCancellationChecker = async () => {
      if (!runLiveness) return; // Quick runs can't be cancelled
      while (!controls.signal.aborted) {
        await abortableSleep(EVAL_CANCEL_POLL_MS, controls.signal);
        if (controls.signal.aborted) return;
        await runLiveness.check();
      }
    };

    // Periodic liveness ping so the run isn't reaped as stalled while working.
    const createHeartbeatLoop = async () => {
      if (runId === null) return;
      while (!controls.signal.aborted) {
        try {
          await runBackend.heartbeat({ runId });
        } catch (error) {
          logger.warn("[evals] Failed to heartbeat eval run", {
            runId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        await abortableSleep(EVAL_HEARTBEAT_MS, controls.signal);
      }
    };

    // Hard whole-run timeout: aborts in-flight work and rejects the race.
    // Returns Promise<never> (only ever rejects) so the race result type stays
    // PromiseSettledResult[].
    // Paused while every remaining case waits behind other runs of the launch.
    const createRunTimeout = (): Promise<never> =>
      new Promise<never>((_, reject) => {
        stopRunDeadline = startRunDeadline(caseLane, budgets.runTimeoutMs, () => {
          const stop = runTimeoutError(budgets.runTimeoutMs);
          abortRun(stop);
          reject(stop);
        });
      });

    // Surface an `EvalRunStoppedError` thrown by ANY iteration immediately
    // (e.g. a per-iteration timeout). `Promise.allSettled` would otherwise
    // swallow it, so the run-level race would never see the stop.
    const never = () => new Promise<never>(() => {});
    const firstLifecycleStop = Promise.race(
      testPromises.map((promise) =>
        promise.then(never, (error) => {
          if (isEvalRunStoppedError(error)) {
            throw error;
          }
          return never();
        }),
      ),
    );
    const allTestsSettled = Promise.allSettled(testPromises);

    let results: PromiseSettledResult<EvalIterationOutcome[]>[];
    const heartbeatLoop = createHeartbeatLoop().catch((error) => {
      logger.warn("[evals] Eval heartbeat loop stopped unexpectedly", {
        runId,
        error: error instanceof Error ? error.message : String(error),
      });
    });

    try {
      // Race tests completing, a lifecycle stop from an iteration, user
      // cancellation, and the hard run timeout.
      results = await Promise.race([
        Promise.race([allTestsSettled, firstLifecycleStop]),
        createCancellationChecker().then(() => {
          // This will never resolve, only reject if cancelled
          return new Promise<never>(() => {});
        }),
        createRunTimeout(),
        // A stop on the run signal (a caller's cancel) ends the run even while
        // no case is listening to it yet.
        whenAborted(abortController.signal).then((): never => {
          throw abortController.signal.reason;
        }),
      ]);
      // allSettled and the lifecycle rejection can resolve in the same turn.
      // A stop already recorded on the run signal wins either race ordering.
      if (
        abortController.signal.aborted &&
        isEvalRunStoppedError(abortController.signal.reason)
      ) {
        throw abortController.signal.reason;
      }
    } catch (error) {
      if (isEvalRunStoppedError(error)) {
        logger.debug("[evals] Run stopped by lifecycle guard", {
          reason: error.stopReason,
        });

        // Give in-flight iterations a brief grace to settle after the abort
        // before we finalize, so partial rows can flush.
        await settleWithin(Promise.allSettled(testPromises), EVAL_ABORT_GRACE_MS);
        if (recorder) {
          await recorder.finalize({
            status: error.terminalStatus,
            notes: error.notes,
            stopReason: error.stopReason,
          });
        }
        return undefined;
      }
      throw error;
    } finally {
      try {
        // Before the heartbeat stops: the run stays alive while it cleans up.
        await runRunCleanupOnce(runPhases, testPromises);
      } finally {
        controls.abort();
        stopRunDeadline?.();
        caseLane.leave();
        void heartbeatLoop;
      }
    }

    const quickRunOutcomes: EvalIterationOutcome[] = [];

    // Aggregate results from all tests
    for (const [resultIndex, result] of results.entries()) {
      if (result.status === "fulfilled") {
        const outcomes = result.value;
        const gradeable = summarizeGradeableEvalIterations(outcomes);
        summary.total += gradeable.total;
        summary.passed += gradeable.passed;
        summary.failed += gradeable.failed;
        summary.policyBlockedIterations += outcomes.filter(
          (outcome) => (outcome.policyBlockCount ?? 0) > 0,
        ).length;
        if (runId === null) {
          quickRunOutcomes.push(...outcomes);
        }
      } else {
        if (
          runId === null &&
          (result.reason instanceof HarnessIterationRecordError ||
            result.reason instanceof ServerNotConnected ||
            result.reason instanceof SavedReplyConnectionError)
        ) {
          throw result.reason;
        }
        // A headless run owns a single case. Its setup failure must settle
        // every unstarted row through the run-level failure handler.
        if (headlessLocalHarness()) throw result.reason;
        // Test failed entirely - log error but continue. A refusal the user
        // or organization fixes in its own settings is recorded, never paged.
        if (
          result.reason instanceof ModelResolutionRefusalError &&
          isOrgConfigurationRefusal(result.reason)
        ) {
          logger.warn("[evals] Test case refused by the organization's AI configuration:", {
            code: result.reason.code,
            message: result.reason.message,
          });
        } else if (result.reason instanceof FrozenRunRefusalError) {
          logger.warn("[evals] Test case refused by a frozen run:", { message: result.reason.message });
        } else if (isBearerRefusal(result.reason)) {
          // The backend ending the job (owner gone, lease lost), not a fault.
          logger.warn("[evals] Test case stopped by a refused job token:", {
            message: result.reason.message,
          });
        } else {
          logger.error("[evals] Test case failed:", result.reason);
        }
        if (!(result.reason instanceof ServerNotConnected)) {
          summary.total += 1;
          summary.failed += 1;
        }
        // A refused model selection or an unreadable client profile never
        // started an iteration, and a refused job token stops the case's loop
        // with its later rows unstarted. Without this, those pre-created rows
        // stay `pending` and say nothing about why: the reason goes on each of
        // that case's pending rows.
        const refusedTest = tests[resultIndex];
        if (
          runId !== null &&
          refusedTest &&
          (result.reason instanceof ModelResolutionRefusalError ||
            result.reason instanceof InvalidClientProfileError ||
            result.reason instanceof ServerNotConnected ||
            result.reason instanceof SavedReplyConnectionError ||
            result.reason instanceof FrozenRunRefusalError ||
            result.reason instanceof LiveSkillStartError ||
            isBearerRefusal(result.reason))
        ) {
          try {
            await persistCaseRefusal({
              runId,
              convexClient,
              runBackend,
              recorder,
              test: refusedTest,
              refusal: result.reason,
              runStartedAt: runSetupStartedAt,
            });
          } catch (refusalPersistError) {
            logger.warn(
              "[evals] Failed to record a case refusal on its rows",
              {
                runId,
                error:
                  refusalPersistError instanceof Error
                    ? refusalPersistError.message
                    : String(refusalPersistError),
              },
            );
          }
        }
      }
    }

    const passRate = summary.total > 0 ? summary.passed / summary.total : 0;

    // Only finalize if we have a recorder (suite runs, not quick runs)
    if (recorder) {
      await recorder.finalize({
        status: creditStop.exhausted ? "failed" : "completed",
        ...(creditStop.exhausted
          ? { notes: creditStop.note ?? creditStopNote(creditStop.recovery) }
          : {}),
        // Record the refusal's recovery on the run so a reader gets the step
        // without walking iterations; the backend rebuilds the link.
        ...(creditStop.exhausted && creditStop.recovery
          ? { creditRecovery: creditStop.recovery }
          : {}),
        summary: {
          total: summary.total,
          passed: summary.passed,
          failed: summary.failed,
          passRate,
          ...(summary.policyBlockedIterations > 0
            ? { policyBlockedIterations: summary.policyBlockedIterations }
            : {}),
        },
      });
    }

    if (runId === null) {
      return { quickRunIterationOutcomes: quickRunOutcomes };
    }
    return undefined;
  } catch (error) {
    await runRunCleanupOnce(runPhases);
    const passRate = summary.total > 0 ? summary.passed / summary.total : 0;
    const errorMessage = error instanceof Error ? error.message : String(error);

    // Persist evidence onto every still-pending row BEFORE finalize so
    // `blockTerminal` cannot strand the run, and so the sweep cannot strip
    // stage metadata from a row whose write failed.
    if (runId !== null) {
      try {
        await persistRunSetupFailure({
          incompleteToolListing: error instanceof ServerNotConnected,
          runId,
          convexClient,
          runBackend,
          recorder,
          observer: setupObserver,
          errorMessage,
          tests,
          runStartedAt: runSetupStartedAt,
        });
      } catch (setupPersistError) {
        logger.warn("[evals] Failed to persist run-setup failure evidence", {
          runId,
          error:
            setupPersistError instanceof Error
              ? setupPersistError.message
              : String(setupPersistError),
        });
      }
    }

    // Only finalize if we have a recorder (suite runs, not quick runs)
    if (recorder) {
      await recorder.finalize({
        status: "failed",
        summary:
          summary.total > 0
            ? {
                total: summary.total,
                passed: summary.passed,
                failed: summary.failed,
                passRate,
              }
            : undefined,
      });
    }

    throw error;
  }
};

export type StreamEmit = (event: EvalStreamEvent) => void;

/**
 * COMP-17: resolve + seed this iteration's case attachments into the fresh
 * sandbox, then splice the COMP-14 note into the case's first model turn.
 * Shared by both iteration runners (local-BYOK + hosted) so the
 * resolve→seed→note-injection sequence can't drift between them. Mutates
 * `promptTurns` in place (each caller builds its own copy per iteration, so
 * this stays iteration-local); fail-honest — a seed failure throws.
 */
async function seedAndAnnotateEvalAttachments(args: {
  bearer: string;
  runId: string;
  testCaseId: string | undefined;
  sandboxId: string;
  promptTurns: PromptTurn[];
  /** See `buildAttachmentsNote`: the tool THIS iteration's reader holds. */
  readWith?: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const seeded = await seedEvalCaseAttachments({
    bearer: args.bearer,
    runId: args.runId,
    testCaseId: args.testCaseId,
    sandboxId: args.sandboxId,
    ...(args.readWith ? { readWith: args.readWith } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
  });
  if (!seeded.note) return null;
  const firstModelTurnIndex = args.promptTurns.findIndex(
    (t) => !isPinnedTurn(t),
  );
  if (firstModelTurnIndex >= 0) {
    args.promptTurns[firstModelTurnIndex] = {
      ...args.promptTurns[firstModelTurnIndex],
      prompt: `${args.promptTurns[firstModelTurnIndex].prompt}\n\n${seeded.note}`,
    };
  }
  // RETURNED as well as applied, because `promptTurns` is not what the model
  // reads. Both runners drive the iteration through `executeSteps`, whose
  // steps come from `resolveSteps(test)` — and that returns `test.steps`
  // verbatim whenever the case carries them, so a case authored in the step
  // model never saw this note at all: the files landed on the box and nothing
  // told the model where. See `annotateStepsWithAttachments`.
  return seeded.note;
}

/**
 * Put the attachment note on the first PROMPT step, which is what the model
 * actually reads.
 *
 * Returns a new array; steps are persisted and replayed, and mutating the
 * case's own objects would write the note into the stored case.
 */
export function annotateStepsWithAttachments(
  steps: TestStep[],
  note: string | null,
): TestStep[] {
  if (!note) return steps;
  const index = steps.findIndex((step) => step.kind === "prompt");
  if (index < 0) return steps;
  const target = steps[index]!;
  if (target.kind !== "prompt") return steps;
  const annotated = [...steps];
  annotated[index] = { ...target, prompt: `${target.prompt}\n\n${note}` };
  return annotated;
}

/**
 * The iteration's trace context plan, as both step-handler builders take it.
 * An iteration without an id is saved nowhere, so it plans nothing.
 */
function evalToolTraceContextOption(
  host: Record<string, unknown> | null | undefined,
  iterationId: string | null | undefined,
): { toolTraceContext?: ToolTraceContextPlan } {
  const toolTraceContext = planEvalToolTraceContext({
    enabled: traceContextEnabled(),
    host,
    iterationId: iterationId || undefined,
  });
  return toolTraceContext ? { toolTraceContext } : {};
}

// PR6: the single local (BYOK) iteration runner for BOTH quick-run modes.
// `emit` present ⇒ streaming (SSE sinks built per turn); absent ⇒ batch (no
// sinks → driveLocalEvalTurn runs headless via a no-op terminal). Replaces the
// former runIterationWithAiSdk + streamIterationWithAiSdk pair, which differed
// only in SSE emission.
const runLocalIteration = async ({
  test,
  runIndex,
  budgets,
  iterationDeadlineAt = Date.now() + budgets.unitTimeoutMs,
  sandboxWait,
  // Suite-level raw set retained for `toolSignals` and model-free fallback;
  // per-iteration tool prep for model cases is delegated to prepareChatV2 below.
  tools: suiteTools,
  selectedServers,
  mcpClientManager,
  recorder,
  testCaseId,
  suiteId,
  modelDefinition,
  modelApiKeys,
  orgModelConfig,
  convexClient,
  runBackend,
  createModel,
  runId,
  abortSignal,
  emit,
  compareRunId,
  toolDescriptionOverride,
  precreatedIterationId,
  onIterationStarted,
  injectOpenAiCompat,
  hostPolicy,
  gradingMode,
  toolSignals,
  setupSignals,
  setupSpans,
  setupAudit,
  suiteHostConfig,
  harnessRuntimeVenue,
  environment,
  projectEnvironmentId,
  orgModelConfigTarget,
  convexAuthToken,
  pinnedSkillSource,
  toolPolicy,
  toolAnnotations,
  toolPolicyWarnings,
  benchmarkWriteGuard,
  effectiveSettings,
  orgLocalUsage,
}: RunIterationAiSdkParams & {
  emit?: StreamEmit;
}): Promise<EvalIterationOutcome> => {
  const toolCallTimeoutForServer = evalToolCallTimeoutForServer(
    budgets,
    buildHostConnectionPins(suiteHostConfig ?? {}, WEB_CALL_TIMEOUT_MS).requestTimeoutByServerId,
  );
  const resolvedTest = resolveEvalTestCase(test);
  // A stored effort matters only to a case that invokes a model: a pinned-only
  // case never does, so a legacy value on it is inert, not refused.
  if (
    turnsNeedModel({
      caseType: test.caseType,
      promptTurns: resolvedTest.promptTurns,
      steps: test.steps,
    })
  ) {
    assertNoStoredAdvancedReasoningEffort(resolvedTest.advancedConfig);
  }
  const toolPolicyGate = resolveEnforcementGate({
    ...(toolPolicy ? { toolPolicy } : {}),
    ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
    ...((testCaseId ?? test.testCaseId)
      ? { testCaseId: testCaseId ?? test.testCaseId }
      : {}),
    runIndex,
    annotations: toolAnnotations ?? new Map(),
    ...(toolPolicyWarnings ? { warnings: toolPolicyWarnings } : {}),
  });

  // Check if run was cancelled before starting iteration
  if (runId !== null) {
    try {
      const currentRun = await runBackend.readRun({ runId });
      if (currentRun?.status === "cancelled") {
        return {
          // A cancelled / deleted-run iteration never executed — never score it
          // as passed. evaluateMultiTurnResults returns passed:true for an
          // all-pinned case with no calls, so override explicitly.
          evaluation: {
            ...evaluateMultiTurnResults(
              resolvedTest.promptTurns,
              [],
              test.isNegativeTest,
              test.matchOptions,
            ),
            passed: false,
          },
          iterationId: undefined,
        };
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      if (
        errorMessage.includes("not found") ||
        errorMessage.includes("unauthorized")
      ) {
        return {
          // A cancelled / deleted-run iteration never executed — never score it
          // as passed. evaluateMultiTurnResults returns passed:true for an
          // all-pinned case with no calls, so override explicitly.
          evaluation: {
            ...evaluateMultiTurnResults(
              resolvedTest.promptTurns,
              [],
              test.isNegativeTest,
              test.matchOptions,
            ),
            passed: false,
          },
          iterationId: undefined,
        };
      }
    }
  }

  const {
    advancedConfig,
    query,
    expectedToolCalls,
    expectedOutput,
    promptTurns,
  } = resolvedTest;
  // PR 4d of the engine consolidation (`~/mcpjam-docs/unification.md`):
  // resolve `systemPrompt` and `temperature` via the shared
  // `resolveExecutionContext` so the suite-level hostConfig's
  // `systemPrompt` / `temperature` act as defaults under the per-case
  // `advancedConfig` overrides. Pre-4d the runner ignored
  // `suiteHostConfig.systemPrompt` / `.temperature` entirely — even
  // though the eval client deliberately omits suite defaults from per-case
  // advancedConfig (see comment at
  // `client/src/components/evals/use-eval-handlers.ts:302`) on the
  // understanding that the runtime applies them. `override-wins`
  // precedence keeps per-case overrides authoritative; the hostConfig
  // fills the gap when the per-case value is absent.
  //
  // `withHostContextSystemPrompt` runs AFTER the resolver because
  // `{{var}}` substitution context is per-RUN
  // (`test.hostConfigOverride.hostContext`), not part of the suite
  // hostConfig.
  const resolvedExecution = resolveExecutionContext({
    hostConfig: suiteHostConfig ?? null,
    overrides: {
      systemPrompt:
        typeof advancedConfig?.system === "string"
          ? advancedConfig.system
          : undefined,
      temperature:
        typeof advancedConfig?.temperature === "number"
          ? advancedConfig.temperature
          : undefined,
    },
    precedence: "override-wins",
  });
  assertNativeDiscovery({ required: resolvedExecution.requireNativeToolDiscovery });
  const turnSkills = iterationTurnSkills({
    pinnedSkillSource,
    execution: resolvedExecution,
    modelContextTokens: modelDefinition.contextLength,
  });
  const system = withHostContextSystemPrompt(
    resolvedExecution.systemPrompt,
    test.hostConfigOverride?.hostContext as Record<string, unknown> | undefined,
  );
  // A case with a saved selection runs the settings resolved once for it
  // (override > selection > host); a legacy case keeps host/override.
  const temperature = effectiveSettings
    ? effectiveSettings.temperature
    : resolvedExecution.temperature;
  const toolChoice = normalizeToolChoice(advancedConfig?.toolChoice);

  // A case whose turns are ALL pinned tool calls is model-free: every
  // model/BYOK setup step below is skipped (a pinned-only case carries
  // display-only model sentinels that must never reach the runtime resolver,
  // which throws on a missing API key). Hybrid cases keep full model setup;
  // their pinned turns run via runPinnedTurn inside the loop.
  const caseNeedsModel = !test.frozenRun && turnsNeedModel({
    caseType: test.caseType,
    promptTurns,
    steps: test.steps,
  });
  // First pinned turn's render-budget override; applied to the shared harness.
  const pinnedRenderTimeoutMs = promptTurns.find(
    (t) =>
      isPinnedTurn(t) && typeof t.pinnedToolCall?.renderTimeoutMs === "number",
  )?.pinnedToolCall?.renderTimeoutMs;

  const modelRuntime = caseNeedsModel && !createModel
    ? resolveEvalModelRuntime({
        test,
        modelDefinition,
        modelApiKeys,
        orgModelConfig,
      })
    : null;

  const runStartedAt = Date.now();
  const iterationMetadataBase: IterationMetadataBase = {};
  if (promptTurns.length > 1) {
    iterationMetadataBase.multiTurn = true;
  }
  if (runId === null && compareRunId) {
    iterationMetadataBase.compareRunId = compareRunId;
    if (hostPolicy?.namedHostId) {
      iterationMetadataBase.quickRunNamedHostId = hostPolicy.namedHostId;
    }
  }
  if (test.frozenRun) iterationMetadataBase.frozenRun = test.frozenRun;
  const resolvedSteps = resolveSteps(test);
  /** Set by attachment seeding below; applied to the executed steps. */
  let attachmentsNote: string | null = null;
  const testCaseSnapshot = {
    title: test.title,
    query,
    provider: test.provider,
    model: test.model,
    runs: test.runs,
    repetitions: test.repetitions,
    passThreshold: test.passThreshold,
    expectedToolCalls,
    isNegativeTest: test.isNegativeTest,
    expectedOutput,
    ...(test.intent !== undefined ? { intent: test.intent } : {}),
    steps: resolvedSteps,
    advancedConfig,
    matchOptions: test.matchOptions,
    hostConfigOverride: test.hostConfigOverride,
  };
  const iterationParamsBase = {
    namedHostId: hostPolicy?.namedHostId,
    ...(harnessRuntimeVenue === "local"
      ? { runtimeVenue: "local" as const, localHarnessId: localHarnessIdOf(harnessOfHostConfig(suiteHostConfig)) }
      : {}),
    testCaseId: test.testCaseId ?? testCaseId,
    iterationNumber: runIndex + 1,
    startedAt: runStartedAt,
    executionType: !caseNeedsModel
      ? ("model_free" as const)
      : resolvedExecution.harness
        ? ("harness" as const)
        : ("model" as const),
    ...(caseNeedsModel && resolvedExecution.harness &&
    isHarnessId(resolvedExecution.harness) &&
    getHarnessAdapter(resolvedExecution.harness).mcpNativeDelivery !==
      "web-connector"
      ? { requireRuntimeStartAck: true }
      : {}),
  };
  // A frozen run's case keeps a row per model, so it pairs on its model.
  const shouldOmitSnapshotForPairing =
    !caseNeedsModel && !test.frozenRun &&
    (precreatedIterationId !== undefined || recorder !== null);
  const iterationParams = {
    ...iterationParamsBase,
    // Model-free (pinned-only) iterations omit the testCaseSnapshot so pairing
    // never compares the backend's display-only sentinel model. A row without
    // a case id still cannot pair (PLB-407). Mirrors the old probe path.
    ...(shouldOmitSnapshotForPairing ? {} : { testCaseSnapshot }),
  };

  const iterationId = precreatedIterationId
    ? precreatedIterationId
    : recorder
      ? await recorder.startIteration(iterationParams)
      : await createIterationDirectly(runBackend, {
          ...iterationParamsBase,
          testCaseSnapshot,
        });
  if (iterationId) onIterationStarted?.(iterationId);

  // PR2: shared per-iteration accumulator (mirrors the batch runner). The
  // streaming runner threads it through `driveLocalEvalTurn` and reads it
  // post-loop / in the catch. `conversationMessages` starts empty; the system
  // is carried out-of-band via `withSystemPrefix` (SSE) + persistence. Pinned
  // fields stay empty/false here (streaming quick-run rejects pinned/model-free
  // up front in `streamTestCase` until PR5).
  const reviewedModelFree = recorder?.reviewedBenchmarkCell && !caseNeedsModel && !test.frozenRun;
  const acc: LocalEvalTurnAcc = {
    ...(reviewedModelFree
      ? { pinnedTrace: new Map<ModelMessage, ModelMessage[]>() }
      : {}),
    conversationMessages: [],
    capturedSpans: [],
    requestPayloads: [],
    accumulatedUsage: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    },
    toolsCalledByPrompt: [],
    assistantMessageByPrompt: [],
    toolErrorsByPrompt: [],
    pinnedToolErrors: [],
    activePromptIndex: -1,
    activePromptInputMessages: [],
    activePartialResponseMessages: [],
    activeCompletedStepCount: 0,
    activeTraceCtx: null,
    iterationError: undefined,
    iterationErrorDetails: undefined,
    stepErrorSource: undefined,
    pinnedSetupFailure: false,
  };
  // PR 4d review fix (CodeRabbit): hoisted so persistence sites in the
  // success + catch paths can prepend the resolved system prompt to
  // the messages array. Mirrors `enhancedSystemPromptForPersist` in
  // `runIterationWithAiSdk`. Empty when `prepareChatV2` throws before
  // returning.
  let streamEnhancedSystemPromptForPersist: string | undefined = undefined;
  // The turns' `skillsAtTurn` rows, set once `prepareChatV2` has prepared the turn.
  let skillsAtTurnForPersist: Array<Record<string, unknown>> | undefined;
  // PR 4d review fix (Cursor Low "Stream snapshots drop system prompt"):
  // PR 4d dropped the `conversationMessages.push({role:"system"})` in
  // this runner, but `buildTraceSnapshotEvent` reads from those arrays
  // mid-run — live SSE traces during a streamed quick run no longer
  // include the resolved system until the final persistence prepend.
  // Wrap message slices with the system prefix everywhere the SSE
  // snapshot consumes them so trace UI viewers see the system as the
  // first message throughout the run.
  const withSystemPrefix = (msgs: ModelMessage[]): ModelMessage[] =>
    streamEnhancedSystemPromptForPersist
      ? [
          {
            role: "system",
            content: streamEnhancedSystemPromptForPersist,
          },
          ...msgs,
        ]
      : msgs;

  // Browser-rendered MCP App eval (PR 9): mirror runIterationWithAiSdk on the
  // streamed path — render MCP App tool results in the headless-Chromium harness
  // and (for models with vision + tool calling) drive them with Computer
  // Use. Declared BEFORE the
  // try so the finally can dispose even on a mid-stream abort.
  const browser = await createBrowserSessionContext({
    callWidgetTool: evalWidgetServerCall(toolPolicyGate, mcpClientManager, toolCallTimeoutForServer),
    getWorkspacePresentation: () => projectWorkspaceTranscript(acc.conversationMessages, test.hostConfigOverride?.hostContext ?? suiteHostConfig?.hostContext, workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride)),
    // Model-free (pinned-only) iterations pass no model: no Computer Use, but
    // the harness still renders pinned widgets and records observations.
    ...(caseNeedsModel ? { model: test.model } : {}),
    mcpClientManager,
    injectOpenAiCompat,
    ...resolveBrowserWidgetSettings(
      suiteHostConfig,
      test.hostConfigOverride,
    ),
    contextDelivery: shouldDeliverModelContext(
      test.hostConfigOverride?.mcpProfile ?? suiteHostConfig?.mcpProfile,
    ),
    ...(pinnedRenderTimeoutMs
      ? { renderTimeoutMs: pinnedRenderTimeoutMs }
      : {}),
  });

  // Reproducible-evals sandbox: provisioned per-iteration inside the try (so a
  // failure is a recorded failed iteration), released in the finally. Declared
  // here so the finally always sees it.
  let evalSandbox: Awaited<ReturnType<typeof provisionEvalSandbox>> | null =
    null;
  const releaseLocalEvalBox = async () => {
    const box = evalSandbox;
    evalSandbox = null;
    if (!box?.ok) return;
    // FORGET, not collect: see the finally below.
    forgetHostedRecording(box.value.sandboxRowId);
    await releaseEvalSandbox({ sandboxRowId: box.value.sandboxRowId }).catch(() => {});
  };
  // EFTW-90: the run's frozen iteration setup, grading and cleanup.
  const phases = iterationPhaseContext({ sandboxWait, config: recorder?.codeGrading, runId, iterationId, caseId: test.testCaseId ?? testCaseId, bearer: () => bearerNow(convexAuthToken), deadlineAt: iterationDeadlineAt, ...(abortSignal ? { signal: abortSignal } : {}) });
  const localAgentSandboxId = () => (evalSandbox?.ok ? evalSandbox.value.sandboxId : undefined);
  // D7: `prepared` (and its `allTools`) is declared inside the try below, so
  // it is out of scope in the catch's own `buildIterationFinishParams` call.
  // Captured here, set once `prepared` is assigned, so BOTH the success and
  // the failure path can attach the tool set the model actually chose
  // between when selection failed mid-run.
  let selectionToolsForFinish: PrepareChatV2Result["allTools"] | undefined;
  // Captured alongside `selectionToolsForFinish` at the same assignment
  // point, but read lazily at each usage site below (both are live
  // references into `prepared` — `discoveryState` mutates in place as the
  // turn's steps run) so the narrowing reflects state AFTER the turn
  // finishes, not the empty state at prepareChatV2 return time.
  let selectionDiscoveryForFinish:
    | {
        progressivePlan: PrepareChatV2Result["progressivePlan"];
        discoveryState: PrepareChatV2Result["discoveryState"];
      }
    | undefined;
  // Maps account-routed calls back to the server's tools. Declared out here
  // because the catch below records a failed turn's calls too.
  let accountRouting: AccountRouting | undefined;
  // A pinned-only case (render check) with no authored predicates defaults to
  // "the widget rendered" — the model-free equivalent of the legacy probe
  // verdict. Mirrors the former runIterationWithAiSdk post-loop. Out here so
  // the failure path declares the same checks. A frozen run's prompts become
  // pinned calls, and a prompt case has no such default, so only a frozen case
  // that had prompt steps goes without it.
  const reviewedToolChecks =
    reviewedModelFree &&
    !test.probeConfig &&
    hasRequiredToolChecks(resolvedSteps);
  const effectivePredicates = test.successPredicates?.length
    ? test.successPredicates
    : !reviewedToolChecks && !test.frozenRun?.hasPromptSteps && isPinnedOnly({ caseType: test.caseType, promptTurns, steps: test.steps })
      ? ([{ type: "widgetRendered" }] as NonNullable<
          typeof test.successPredicates
        >)
      : undefined;
  // The checks' results once the verdict has measured them. Out here so a
  // failure after that (finalization included) reports them as measured.
  let measuredPredicateResults: PredicateResult[] | undefined;
  // Failed interact / widget-DOM-assert steps. Out here so a failure after
  // they were recorded still reports them on the `platform:widgetCheck` row.
  let stepScriptedFailures: { toolName: string; reason: string }[] = [];

  try {
    const startRefusal = iterationId
      ? recorder?.nativeStartRefusalFor?.(iterationId)
      : undefined;
    if (startRefusal) throw startRefusal;
    // See `runIterationWithAiSdk`: adopt the chat-side pipeline inside the try
    // so prep failures become a recorded failed iteration. Like that runner,
    // `builtInTools` stays absent on the local BYOK path (no Convex auth to
    // bill web_search against) — the null-ctx call just debug-logs requests.
    // Model-free (pinned-only) iterations skip tool/system/model prep — see
    // `runIterationWithAiSdk`. `prepared`/`llmModel` stay null and are only
    // read inside the model-turn branch, unreachable when caseNeedsModel false.
    let prepared: PrepareChatV2Result | null = null;
    let llmModel: LanguageModel | null = null;
    if (caseNeedsModel) {
      throwIfDescriptionOverrideOnHarness(
        toolDescriptionOverride,
        resolvedExecution.harness,
      );
      resolveHostTools(
        { builtInToolIds: resolvedExecution.builtInToolIds },
        null,
      );
      prepared = await prepareChatV2({
        ...(recorder?.previewSkillTarget ? { previewSkillTarget: recorder.previewSkillTarget, abortSignal } : {}),
        mcpClientManager,
        selectedServers,
        serverNames: serverNamesForEval(
          selectedServers,
          environment,
          recorder?.climbServerInstructionLabel,
        ),
        modelDefinition,
        systemPrompt: system,
        temperature,
        requireToolApproval: appliedToolApproval(
          "eval",
          resolvedExecution.requireToolApproval,
        ),
        respectToolVisibility: hostPolicy?.respectToolVisibility,
        runUnloadedToolCalls: resolvedExecution.runUnloadedToolCalls,
        modelVisibleMcpToolResults: hostPolicy?.modelVisibleMcpToolResults,
        toolCallTimeoutForServer,
        ...(resolvedExecution.harness
          ? { harness: resolvedExecution.harness }
          : {}),
        ...(descriptionOverridesFromMarker(toolDescriptionOverride)
          ? {
              toolDescriptionOverrides: descriptionOverridesFromMarker(
                toolDescriptionOverride,
              ),
            }
          : {}),
        skills: turnSkills.skills,
        ...evalMcpResourceTools(test, suiteHostConfig),
        // Host progressive-discovery toggle, same conversion as the chat-v2
        // routes and the session-sim runner. Only an explicit host value is
        // forwarded — absent stays undefined so prepareChatV2 keeps its
        // "auto" threshold behavior.
        ...(resolvedExecution.progressiveToolDiscovery !== undefined
          ? {
              progressiveToolDiscovery: {
                enabled: resolvedExecution.progressiveToolDiscovery,
              },
            }
          : {}),
        priorMessages: [],
      });
      // PR 4d review fix (CodeRabbit "Use the dedicated system: field in
      // streamIterationWithAiSdk"): align the streaming local-BYOK runner
      // with the non-stream variant's chat-aligned shape. Pre-fix this
      // runner pushed the system into `conversationMessages` AND omitted
      // `system:` on the `streamText({...})` call below, so a streamed
      // eval and a non-stream eval of the same case produced different
      // transcript shapes. Now the system flows via the dedicated
      // `system:` field, the runner-side `conversationMessages` stays
      // system-free, and persistence prepends the resolved value at write
      // time (mirroring the non-stream runner's PR 4d Codex P2 fix).
      streamEnhancedSystemPromptForPersist = prepared.enhancedSystemPrompt;
      skillsAtTurnForPersist = turnSkills.skillsAtTurn;
      if (toolDescriptionOverride) {
        stampDescriptionExperiment(
          iterationMetadataBase,
          toolDescriptionOverride,
          descriptionAppliedOnPreparedTools(
            prepared.allTools,
            toolDescriptionOverride,
          ),
        );
      }
      selectionToolsForFinish = prepared.allTools;
      selectionDiscoveryForFinish = {
        progressivePlan: prepared.progressivePlan,
        discoveryState: prepared.discoveryState,
      };
      accountRouting = accountRoutingFromTools(prepared.allTools);

      llmModel = createModel
        ? createModel(modelDefinition, { iterationNumber: runIndex + 1 })
        : customModelWithProtocol(
            createLlmModel(
              modelDefinition,
              modelRuntime!.apiKey,
              modelRuntime!.baseUrls,
              modelRuntime!.customProviders,
            ),
            modelDefinition,
            modelRuntime!.customProviders,
          );

      // Reproducible evals: boot a fresh ephemeral sandbox from the suite's
      // pinned image and expose it to the agent as a `bash` tool. The personal
      // computer stays banned; this is the per-iteration reproducible path. A
      // provision failure becomes a recorded failed iteration (we're in the
      // try); the finally releases the box. Runs BEFORE the toolChoice check
      // below so a forced `toolChoice: { toolName: "bash" }` on a pinned-env run
      // sees `bash` in `prepared.allTools` instead of failing "not available".
      //
      // This whole block is under `caseNeedsModel` BY DESIGN: a model-free
      // (pinned-only) iteration has no agent turn, so nothing would ever invoke
      // the bash tool — provisioning a paid sandbox for it would be pure waste.
      const pinnedEnvironmentId = (
        environment as { computerEnvironmentId?: string } | undefined
      )?.computerEnvironmentId;
      // TERMINAL ONLY, and no `runtimeKind`. This is the local-BYOK path: it
      // resolves NO built-in tools at all (there is no Convex auth to execute
      // them with), so a browser can never be advertised here and a desktop
      // box would be paid for and unused.
      if (pinnedEnvironmentId && runId !== null) {
        // Don't provision unless this server is a fully-configured data plane.
        // Provisioning only needs the user bearer, but EXEC needs E2B_API_KEY
        // and RELEASE needs a server-to-server credential — without them
        // releaseEvalSandbox silently no-ops, so each iteration would boot a
        // paid box only the backend TTL GC could reap. Fail loudly instead.
        const unavailable = harnessBoxUnavailableReason(
          "This eval needs its selected computer image",
        );
        if (unavailable) throw new Error(unavailable);
        const capacityBudgetMs = sandboxWait ? CASE_WAIT_MS : Math.min(
          EVAL_SANDBOX_CAPACITY_POLICY.totalBudgetMs,
          Math.max(0, iterationDeadlineAt - Date.now()),
        );
        const capacityStartedAt = Date.now();
        evalSandbox = await admitSandbox(sandboxWait, {
          timeoutMs: capacityBudgetMs,
          bearer: bearerNow(convexAuthToken),
          runId: String(runId),
          ...(iterationId ? { iterationId: String(iterationId) } : {}),
          ...(abortSignal ? { signal: abortSignal } : {}),
        }, phases);
        if (!evalSandbox.ok) {
          const error = new Error(describeEvalSandboxRefusal(evalSandbox));
          if (
            evalSandbox.status === 503 &&
            evalSandbox.code === "at_capacity"
          ) {
            iterationMetadataBase.timeout = {
              clock: "sandboxCapacity",
              budgetMs: capacityBudgetMs,
              elapsedMs: Date.now() - capacityStartedAt,
            };
            Object.assign(error, {
              clock: "sandboxCapacity",
              timeout: iterationMetadataBase.timeout,
            });
          }
          throw error;
        }
        // COMP-17: seed the case's pinned attachments into the fresh box before
        // it's exposed as `bash`. Runs BEFORE buildEvalBashTool so the model's
        // first turn already sees the files. Fail-honest — a seed failure throws
        // (we're inside the try) and becomes a recorded failed iteration rather
        // than a silent run without the files.
        // This path is TERMINAL-only (see the comment on the branch), so the
        // reader is always the `bash` tool injected on the next line.
        attachmentsNote = await seedAndAnnotateEvalAttachments({
          bearer: bearerNow(convexAuthToken),
          runId: String(runId),
          // The EFFECTIVE id. Today the fallback is unreachable here — the
          // outer `testCaseId` is the quick/single-case surface, which passes
          // `runId: null`, and no box is booted without a run — but the two
          // must not disagree if that ever changes: a seeder handed
          // `undefined` returns no note and silently seeds nothing.
          //
          // MIND THE PRECEDENCE. This matches the persistence sites, which
          // prefer `test.testCaseId`; the two `resolveEnforcementGate` calls
          // resolve the same pair the other way round (`testCaseId ??
          // test.testCaseId`). Neither order is reachable with both ids set,
          // so nothing diverges today — but a path that ever sets both must
          // reconcile them rather than pick one, or a case would seed its
          // attachments under one id and be policy-gated under the other.
          testCaseId: test.testCaseId ?? testCaseId,
          sandboxId: evalSandbox.value.sandboxId,
          promptTurns,
          ...(abortSignal ? { signal: abortSignal } : {}),
        });
        prepared.allTools[EVAL_BASH_TOOL_NAME] = buildEvalBashTool({
          sandboxId: evalSandbox.value.sandboxId,
        });
      }

      if (
        toolChoice &&
        typeof toolChoice === "object" &&
        !Object.hasOwn(prepared.allTools, toolChoice.toolName) &&
        // `computer` / `finish_widget` are merged into the tool map below, so a
        // forced tool choice naming one of them is valid on computer-capable drivers.
        !Object.hasOwn(browser.computerWidgetTools, toolChoice.toolName)
      ) {
        throw new Error(
          `Configured tool choice '${toolChoice.toolName}' is not available for this eval run.`,
        );
      }
    }

    // Last before the first turn, so the agent's box holds what setup created.
    await runIterationSetupOrThrow(phases, localAgentSandboxId(), iterationMetadataBase);
    // PR 5a abort helpers — mirror the non-stream runner's pattern. The
    // iteration row is persisted as `cancelled` before returning, so a stopped
    // trial reads as stopped rather than sitting `running` forever, and the id
    // is handed back so the stream route can resolve the terminal row.
    const localIsAborted = () => abortSignal?.aborted === true;
    const returnLocalCancelled = async () => {
      await finishLocalIterationPhases(phases, { notRun: "Not run: the iteration was stopped.", releaseAgentBox: releaseLocalEvalBox }, iterationMetadataBase);
      await markIterationStopped({
        runBackend,
        iterationId,
        attemptId: iterationId
          ? recorder?.executionAttemptIdFor?.(iterationId)
          : undefined,
        abortSignal,
      });
      return {
        // Aborted mid-iteration — never score as passed (a pinned-only case would
        // otherwise short-circuit to passed:true).
        evaluation: {
          ...evaluateMultiTurnResults(
            promptTurns,
            acc.toolsCalledByPrompt,
            test.isNegativeTest,
            test.matchOptions,
          ),
          passed: false,
        },
        iterationId,
      };
    };

    // A snapshot replaces the viewer's call list. This engine's transcript keeps
    // a pinned call only as text, so earlier turns come from the run's own list.
    const callsSoFar = (
      turnIndex: number,
      messages: ModelMessage[],
    ): ToolCall[] =>
      mergeToolCalls(
        acc.toolsCalledByPrompt.slice(0, turnIndex + 1).flat(),
        routeToolCalls(
          extractToolCallsFromConversation({ messages }),
          accountRouting,
        ),
      );

    // Streaming play-by-play, built once and consumed by the executeSteps handlers
    // (per turn). `undefined` in batch mode (no `emit`) → headless. The per-turn
    // `step_status` it emits coexists with executeSteps' per-step status (different
    // reducer keys; the editor prefers per-step).
    const makeSinks:
      ((turnIndex: number, prompt: string) => LocalEvalTurnSinks) | undefined =
      emit
        ? (turnIndex, prompt) => ({
            emit,
            getStepIndex: () => acc.activeCompletedStepCount,
            onTurnStart: () => {
              emit({ type: "turn_start", turnIndex, prompt });
              emit({
                type: "step_status",
                turnIndex,
                kind: "prompt",
                status: "running",
              });
            },
            onStepSnapshot: ({ stepIndex, messages, spans, usage }) => {
              emit(
                buildTraceSnapshotEvent({
                  turnIndex,
                  stepIndex,
                  snapshotKind: "step_finish",
                  messages: withSystemPrefix(messages),
                  spans,
                  actualToolCalls: callsSoFar(turnIndex, messages),
                  usage,
                }),
              );
            },
            onTurnFailure: ({
              messages,
              spans,
              usage,
              stepIndex,
              iterationError: turnError,
            }) => {
              emit(
                buildTraceSnapshotEvent({
                  turnIndex,
                  ...(stepIndex != null ? { stepIndex } : {}),
                  snapshotKind: "failure",
                  messages: withSystemPrefix(messages),
                  spans,
                  actualToolCalls: callsSoFar(turnIndex, messages),
                  usage,
                }),
              );
              emit({
                type: "step_status",
                turnIndex,
                kind: "prompt",
                status: "fail",
                detail: turnError,
              });
              emit({ type: "error", message: turnError });
            },
            onTurnSuccess: ({ messages, spans, usage }) => {
              emit(
                buildTraceSnapshotEvent({
                  turnIndex,
                  snapshotKind: "turn_finish",
                  messages: withSystemPrefix(messages),
                  spans,
                  actualToolCalls: callsSoFar(turnIndex, messages),
                  usage,
                }),
              );
              emit({ type: "turn_finish", turnIndex });
              emit({
                type: "step_status",
                turnIndex,
                kind: "prompt",
                status: "ok",
              });
            },
            onPinnedTurn: (ctx) =>
              emitPinnedTurnSse(
                {
                  emit,
                  withSystemPrefix,
                  extractToolCalls: (messages) =>
                    callsSoFar(turnIndex, messages),
                  buildTraceSnapshotEvent,
                },
                { turnIndex, ...ctx },
              ),
          })
        : undefined;

    // Fail-fast skipped steps (PR6) → persisted to metadata.skippedSteps.
    let stepSkippedSteps: unknown[] = [];
    // One verdict row per authored step → persisted to metadata.stepResults
    // (the clean per-step contract the public /steps API projects).
    let stepResults: unknown[] = [];
    // §2: failed interact / widget-DOM-assert steps recorded in StepExecutionState
    // (not in browser.scriptedCheckFailures) are folded into the verdict's
    // scripted-check gate, via `stepScriptedFailures` above, so they actually
    // fail the iteration.
    // Drive the iteration through the sequential executeSteps engine: the handlers
    // wrap driveLocalEvalTurn (which mutates `acc`), so the post-loop verdict +
    // finishParams below consume `acc` + the executor's StepExecutionState.
    // ANNOTATED for the same reason as the hosted path: `resolveSteps` returns
    // `test.steps` verbatim when the case carries them, so the note applied to
    // `promptTurns` above would never reach a step-authored case.
    const steps = annotateStepsWithAttachments(
      withCaseArgumentMatching(resolvedSteps, test.matchOptions),
      attachmentsNote,
    );
    const stepHandlers = buildLocalStepHandlers({
      acc,
      ...evalToolTraceContextOption(suiteHostConfig, iterationId),
      // One turn's slice of the run's frozen budget. Nested under the
      // iteration clock the runner already armed, so a wedged provider call
      // costs one turn rather than the iteration's whole allowance.
      turnTimeoutMs: budgets.turnTimeoutMs,
      toolCallTimeoutForServer,
      turnRetries: budgets.turnRetries,
      browser,
      mcpClientManager,
      selectedServers,
      resolvePinnedServerKey: (pinned) =>
        resolvePinnedServerKey(
          pinned,
          environment,
          selectedServers,
          mcpClientManager,
          recorder,
        ),
      prepared,
      llmModel,
      test,
      runStartedAt,
      runIndex,
      iterationId,
      suiteId,
      runId,
      testCaseId,
      abortSignal,
      toolChoice,
      ...(effectiveSettings?.providerOptions
        ? { providerOptions: effectiveSettings.providerOptions }
        : {}),
      ...(orgLocalUsage
        ? {
            beforeModelCall: async (workload: {
              tools: ToolSet;
              messages: ModelMessage[];
            }) => {
              const admitted = await resolveOrgProviderRuntimeForTarget(
                { projectId: orgLocalUsage.projectId },
                orgLocalUsage.providerKey,
                String(modelDefinition.id),
                { bearerToken: bearerNow(convexAuthToken) },
                {
                  modelSelection: orgLocalUsage.modelSelection,
                  modelWorkload: modelWorkloadFor({
                    sourceType: "eval",
                    ...workload,
                  }),
                },
              );
              if (admitted.runtimeLocation !== "local") {
                throw new Error(
                  "Organization runtime changed before the eval turn. Restart the run.",
                );
              }
              // Execute the config this admission returned, including rotations
              // and endpoint changes since the iteration's initial setup. The
              // turn's later steps and retries each ask again first.
              assertOrgModelAllowed(admitted.provider, String(modelDefinition.id));
              return admitEachLocalOrgAttempt(
                buildGuardedOrgModel(admitted.provider, String(modelDefinition.id)),
                admitted.admission,
                String(modelDefinition.id),
              );
            },
            onModelCallSettled: (event: LocalModelCallSettled) =>
              postEvalOrgLocalUsage({
                context: orgLocalUsage,
                event,
                modelId: String(modelDefinition.id),
                // What the call was sent: the chat pipeline's resolved value
                // (it omits a temperature the model does not accept).
                effectiveSettings: {
                  ...(prepared?.resolvedTemperature != null
                    ? { temperature: prepared.resolvedTemperature }
                    : {}),
                  ...(effectiveSettings?.providerOptions &&
                  effectiveSettings.reasoningEffort
                    ? { reasoningEffort: effectiveSettings.reasoningEffort }
                    : {}),
                },
                iterationId,
                runId,
                convexAuthToken,
                selectedServers,
              }),
          }
        : {}),
      toolPolicyGate,
      extractToolCalls: (params) =>
        routeToolCalls(
          extractToolCallsExcludingPolicyBlocks(
            params,
            toolPolicyGate?.blockedToolCallIds() ?? new Set(),
          ),
          accountRouting,
        ),
      // Per-turn streaming play-by-play (headless in batch).
      buildSinks: makeSinks,
    });
    const toolDeclarations = collectToolDeclarations(mcpClientManager, selectedServers);
    const stepState = createStepExecutionState({
      ...toolDeclarations,
      accountRouting,
      getToolInventory: () => {
        if (prepared?.allTools) {
          return toTranscriptToolInventory(
            selectionDiscoveryForFinish
              ? narrowToolsToAdvertised(
                  prepared.allTools,
                  selectionDiscoveryForFinish.progressivePlan,
                  selectionDiscoveryForFinish.discoveryState,
                )
              : prepared.allTools,
            collectToolAnnotations(mcpClientManager, selectedServers),
            toolDeclarations,
          );
        }
        const captured = collectToolDeclarations(
          mcpClientManager,
          selectedServers,
        );
        if (
          captured.declarationsCaptured === "complete" ||
          (captured.toolDeclarations?.length ?? 0) > 0
        ) {
          return declarationsToToolInventory(captured.toolDeclarations);
        }
        return Object.keys(suiteTools).length > 0
          ? toTranscriptToolInventory(
              suiteTools,
              collectToolAnnotations(mcpClientManager, selectedServers),
              captured,
            )
          : undefined;
      },
    });
    stepState.reviewedToolChecks = reviewedToolChecks;
    const projectTarget = resolveOrgTargetForEval(test, orgModelConfigTarget);
    const capture = previewSkillCapture(recorder, iterationId, prepared?.previewSkillEvidence);
    const stepOutcome = await executeStepsWithClientControls({
      setupFailure: capture?.setupFailure,
      steps,
      state: stepState,
      browser,
      handlers: capture?.observe(stepHandlers) ?? stepHandlers,
      projectSecrets: projectSecretsFor({
        bearer: () => bearerNow(convexAuthToken),
        ...(projectTarget && "projectId" in projectTarget ? { projectId: projectTarget.projectId } : {}),
        ...(projectEnvironmentId ? { environmentId: projectEnvironmentId } : {}),
      }),
      inputAnswers: caseInputAnswers(test, mcpClientManager),
      onClientDecision: (span) => acc.capturedSpans.push(span),
      resolveDeniedToolServer: (step) =>
        resolvePinnedServerKey(step, environment, selectedServers, mcpClientManager, recorder),
      isAborted: localIsAborted,
      // PR5: per-step status → SSE (keyed by stepId for per-card ticking).
      ...(emit
        ? {
            onStepStatus: (e) =>
              emit({
                type: "step_status",
                turnIndex: e.turnOrdinal,
                stepId: e.stepId,
                kind: e.kind,
                status: e.status,
              }),
          }
        : {}),
    }, browser, {
      bearer: bearerNow(convexAuthToken),
      eligible: !harnessOfHostConfig(workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride)),
      hasSavedAnswers: Boolean(test.inputAnswers?.length),
      toolApprovals: test.toolApprovals,
      requireToolApproval: (test.hostConfigOverride?.requireToolApproval ?? suiteHostConfig?.requireToolApproval) === true,
      host: workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride),
      servers: selectedServers.map((id) => ({ id, name: getServerLabelForEvalError(id, environment) })),
      signal: abortSignal,
    });
    if (!resolvedExecution.harness) {
      await recordClimbToolObservation(
        recorder, iterationId, mcpClientManager, toolDeclarations, selectedServers,
        getCanonicalModelId(String(modelDefinition.id), modelDefinition.provider),
      );
    }
    await capture?.persist();
    // Fail-fast skipped steps (PR6) → persisted to metadata.skippedSteps.
    stepSkippedSteps = [...(test.frozenRun?.skippedSteps ?? []), ...stepState.skippedSteps];
    // One verdict row per authored step → metadata.stepResults.
    stepResults = [...buildStepResultRecords(stepState, steps), ...frozenSkippedStepResults(test)];
    // §2: interact / widget-assert failures → the scripted-check gate below.
    stepScriptedFailures = buildStepScriptedCheckFailures(stepState);
    // The executor's own report comes first. A turn the engine saw cancelled
    // is cancelled whether or not the run's signal happens to read that way
    // from here — re-reading the signal is a second source of truth for a fact
    // the outcome already carries.
    if (isIterationBudgetAbort(undefined, abortSignal)) {
      await finishLocalIterationPhases(phases, { notRun: "Not run: the iteration timed out.", releaseAgentBox: releaseLocalEvalBox }, iterationMetadataBase);
      throw abortSignal?.reason;
    }
    if (acc.timeout) iterationMetadataBase.timeout = acc.timeout;
    // An error a turn hit is on `acc` already. One no turn reports, such as
    // a case that couldn't start (a secret it can't fill) or an agent step's
    // failed model call, is the executor's alone.
    if (stepOutcome.iterationError && !acc.iterationError) {
      acc.iterationError = stepOutcome.iterationError;
      if (stepOutcome.iterationErrorDetails) acc.iterationErrorDetails = stepOutcome.iterationErrorDetails;
      if (stepOutcome.errorSource === "model") acc.stepErrorSource = "model";
      if (stepOutcome.errorInfra) acc.stepErrorEvidence = stepOutcome.errorInfra;
      if (stepOutcome.setupFailure) acc.pinnedSetupFailure = true;
    }
    if (stepOutcome.cancelled || localIsAborted()) {
      return await returnLocalCancelled();
    }

    // Widget→host tool calls (a tool a widget invoked, e.g. from an authored
    // click) live outside the model transcript. Fold them into each turn's
    // actual-call set ONCE here, so a single "tool was called" check sees them
    // whether it's authored as an expected tool call (matcher, below) OR as a
    // predicate (per-turn `checks` + case-level, which read `evaluation`'s
    // flattened calls). Widget calls are real tool calls, so they participate in
    // matching uniformly — including counting as actuals for extras/negative
    // accounting (a click that fires a tool the case forbade SHOULD fail it).
    const toolsCalledByPromptWithWidgets = mergeToolCallsByPromptIndex(
      mergeViewToolEvidence(acc.toolsCalledByPrompt, browser.viewToolCalls ?? []),
      widgetToolCallsByPromptIndex(browser.browserInteractionSteps),
    );
    // Per-turn predicate results from step assert execution facts (not a
    // re-evaluation of promptTurns.checks — avoids duplicates vs executeSteps).
    const turnCheckResults = resolveTurnCheckResultsFromStepExecution(
      stepState,
      steps,
    );
    const failOnToolError = failsOnToolError(
      advancedConfig,
      test.acceptancePolicy,
    );
    const traceForGate =
      acc.capturedSpans.length > 0 || acc.conversationMessages.length > 0
        ? {
            ...(acc.capturedSpans.length > 0
              ? { spans: acc.capturedSpans }
              : {}),
            messages: acc.conversationMessages as ModelMessage[] as Array<{
              role: string;
              content: unknown;
            }>,
          }
        : undefined;
    // Flush the last turn's groups so a trailing turn's unrun checks still fail
    // closed, before the shared verdict reads scripted-check failures. (Flush
    // only mutates `scriptedCheckFailures`, which no earlier gate reads, so
    // doing it here is equivalent to the former post-finalize position.)
    browser.flushActiveWidgetChecks();
    const toolAnnotations = collectToolAnnotations(
      mcpClientManager,
      selectedServers,
    );
    // Single verdict boundary — matcher + case predicates + ordering + all gates.
    const { evaluation, passed, predicateResults, platformGates } = buildEvalIterationVerdict({
      ...toolDeclarations,
      accountRouting,
      pinnedCalls: stepState.pinnedCalls,
      clientDecisions: stepState.clientDecisionLog?.decisions,
      promptTurns,
      toolsCalledByPrompt: toolsCalledByPromptWithWidgets,
      isNegativeTest: test.isNegativeTest,
      matchOptions: test.matchOptions,
      // Skill-tool calls are exempt from tool-call expectations (a skill load is
      // agent housekeeping); active only when skill tools were advertised.
      skillToolsActive: hasSkillTools(Object.keys(prepared?.allTools ?? {})),
      mcpResourceToolNames: builtInMcpResourceToolNames(prepared?.allTools ?? {}),
      // The registry the model actually saw this iteration. Checks that
      // compare a call against what the server DECLARED (its input schema,
      // its `destructiveHint`) read it here and report `status: "error"` when
      // it is absent — so it must be the ADVERTISED set, not the complete
      // one. `prepared.allTools` is always complete; under progressive
      // discovery the model was shown a subset, and letting a check read a
      // declaration for a tool the model never saw is the same mistake D7
      // narrows against one call below.
      ...(prepared?.allTools
        ? {
            selectionTools: selectionDiscoveryForFinish
              ? narrowToolsToAdvertised(
                  prepared.allTools,
                  selectionDiscoveryForFinish.progressivePlan,
                  selectionDiscoveryForFinish.discoveryState,
                )
              : prepared.allTools,
          }
        : {}),
      // The AI SDK ToolSet above drops the server's `annotations`; they come
      // from the manager's own tools/list cache instead.
      ...(toolAnnotations ? { selectionToolAnnotations: toolAnnotations } : {}),
      turnCheckResults,
      effectivePredicates,
      trace: traceForGate,
      usage: hasReportedUsage(acc.accumulatedUsage)
        ? acc.accumulatedUsage
        : undefined,
      renderObservations: summarizeRenderObservations(
        browser.widgetRenderObservations,
      ),
      toolErrors: acc.pinnedToolErrors,
      iterationError: acc.iterationError,
      failOnToolError,
      pinnedToolErrors: acc.pinnedToolErrors,
      // §2: legacy push-model failures + executeSteps interact/widget-assert failures.
      scriptedCheckFailures: [
        ...browser.scriptedCheckFailures,
        ...stepScriptedFailures,
      ],
      // Guards against vacuous passes. @see assessAgentActivity
      agentActivity: assessAgentActivity({
        modelFree: isModelFreeCase(test),
        isNegativeTest: test.isNegativeTest === true,
        // Resolved: steps-authored cases leave the top-level list undefined.
        expectedToolCalls: resolveEvalTestCase(test).expectedToolCalls.length,
        toolSurface: {
          mcpTools: Object.keys(prepared?.allTools ?? {}).length,
          browserTools:
            parseBrowserToolPolicy(resolvedExecution.browserToolPolicy, {
              source: "agent-activity",
              // The delivery parse above already reported a malformed policy.
              quiet: true,
            }) !== undefined,
        },
        toolCalls: toolsCalledByPromptWithWidgets.flat().length,
        modelInvocations: countModelInvocations({
          spans: traceForGate?.spans,
          messages: traceForGate?.messages,
        }),
      }),
    });
    measuredPredicateResults = predicateResults;
    const promptTraceSummaries = buildPromptTraceSummaries(
      evaluation,
      turnCheckResults,
    );
    const usageFinal: UsageTotals = copyUsageTotals(acc.accumulatedUsage);
    const widgetSnapshots = await captureMcpAppWidgetSnapshots({
      injectOpenAiCompat,
      messages: acc.conversationMessages,
      mcpClientManager,
      uploadTarget: evalSnapshotUploadTarget(bearerForCleanup(convexAuthToken), iterationId),
    });
    // PR (this change): the resolved system prompt now flows through
    // `appendEvalTurnTrace.systemPrompt`. The `withSystemPrefix`
    // closure above still applies the prefix to LIVE SSE
    // `trace_snapshot` events for the test-runner UI (different
    // consumer than the stored transcript).
    // OUR infrastructure (the model provider) failed the turn? Typed evidence
    // only; a pinned setup failure is the server's, never infra.
    const localInfraError = acc.pinnedSetupFailure
      ? undefined
      : resolveIterationInfraError(
          {
            iterationError: acc.iterationError,
            timeout: acc.timeout,
            errorInfra: acc.stepErrorEvidence,
          },
          // A direct call on the caller's own key: ours to exclude only when
          // it reached a first-party hosted provider.
          byokEndpointOwnership(modelDefinition.provider),
        );
    const creditRefusal = {
      message: acc.iterationError,
      details: acc.iterationErrorDetails,
    };
    // Only MCPJam's own stop refusal names a step. Another error's body
    // is not ours to repeat as an instruction.
    const stopRefusal = runStopRefusal(creditRefusal);
    const creditsExhausted = stopRefusal !== undefined;
    const creditRecovery = stopRefusal?.recovery;
    if (creditRecovery) iterationMetadataBase.creditRecovery = creditRecovery;
    const codeGrading = (await finishLocalIterationPhases(phases, {
      ...(acc.pinnedSetupFailure || localInfraError ? { notRun: "Not run: the iteration didn't finish." } : {}),
      input: () => buildGradingInput({ scenario: { title: test.title, isNegativeTest: test.isNegativeTest }, messages: acc.conversationMessages as Array<{ role: string; content: unknown }>, toolCalls: evaluation.toolsCalled, usage: hasReportedUsage(usageFinal) ? usageFinal : undefined, ...(test.expectedOutput ? { expectedOutput: test.expectedOutput } : {}), expectedToolCalls: test.expectedToolCalls }),
      agentSandboxId: localAgentSandboxId(),
      releaseAgentBox: releaseLocalEvalBox,
    }, iterationMetadataBase)) ?? test.codeGradingNotRun;
    const finishParams = buildIterationFinishParams({
      iterationId,
      ...(codeGrading ? { codeGrading } : {}),
      platformGates,
      // The layer that failed, when this driver could tell — the local twin of
      // the hosted path's `stepError`. Without it a local-BYOK trial that died
      // on the model call finalizes uncategorised, which is the very failure
      // the provider-error work removed on the hosted path.
      ...(acc.stepErrorSource
        ? { stepError: { source: acc.stepErrorSource } }
        : {}),
      // Keys shadow-mismatch telemetry only; never read for the verdict.
      ...(runId !== null ? { runId: String(runId) } : {}),
      // The run's FROZEN position. Threaded so a per-suite `off` is honoured on
      // THIS pass (it used to be visible only to the judge second pass, which
      // reads the run row) and so a run can reach `enforce` at all.
      ...(gradingMode ? { gradingMode } : {}),
      scoreMatchOptions: scoreMatchOptionsFor(test.matchOptions, promptTurns),
      ...(test.isNegativeTest ? { isNegativeTest: true } : {}),
      passed,
      evaluation,
      usage: usageFinal,
      messages: localTraceMessages(acc),
      // Same gate as the `model` field above: a model-free case reaches this
      // runner with a DISPLAY-ONLY sentinel (`executeTestCase` hands it a
      // `pinned-only` definition and never resolves a real id), and attributing
      // the session to that sentinel would label it with a model that never ran.
      ...(caseNeedsModel ? { modelId: test.model } : {}),
      ...(streamEnhancedSystemPromptForPersist
        ? { systemPrompt: streamEnhancedSystemPromptForPersist }
        : {}),
      ...(skillsAtTurnForPersist
        ? { skillsAtTurn: skillsAtTurnForPersist }
        : {}),
      spans: acc.capturedSpans,
      requestPayloads: acc.requestPayloads,
      prompts: promptTraceSummaries,
      ...(widgetSnapshots ? { widgetSnapshots } : {}),
      // PR 9: browser artifacts from the streamed Computer Use path.
      widgetRenderObservations: browser.widgetRenderObservations,
      browserInteractionSteps: browser.browserInteractionSteps,
      // A model-free pinned setup failure (server not connected) records as
      // `setup_failed` — it never reached the question; an infra failure as
      // `failed` + `infraError`; everything else completes (a failed verdict
      // is still a completed run). Mirrors the former runIterationWithAiSdk.
      status: acc.pinnedSetupFailure
        ? "setup_failed"
        : localInfraError
          ? "failed"
          : "completed",
      recording: recordingOutcome({
        log: stepState.clientDecisionLog,
        interactionFailures: stepState.interactionFailures,
        browserInteractionSteps: browser.browserInteractionSteps,
      }),
      ...(localInfraError ? { infraError: localInfraError } : {}),
      startedAt: runStartedAt,
      // PR 5a (mirror PR 4b): if the per-turn loop set `iterationError`
      // via the failure-detection branch, surface it on the persisted
      // iteration via `status:"completed"` + `error` — the run
      // completed cleanly but the cycle failed.
      ...(acc.iterationError ? { error: acc.iterationError } : {}),
      ...(acc.iterationErrorDetails
        ? { errorDetails: acc.iterationErrorDetails }
        : {}),
      predicateResults,
      ...(toolPolicyGate?.blocks.length
        ? { policyBlocks: toolPolicyGate.blocks }
        : {}),
      ...(toolPolicyGate?.warnings.length
        ? { policyWarnings: toolPolicyGate.warnings }
        : {}),
      ...(toolPolicyGate ? { toolPolicy: toolPolicyGate.policy } : {}),
      ...(stepSkippedSteps.length ? { skippedSteps: stepSkippedSteps } : {}),
      ...(stepResults.length ? { stepResults } : {}),
      stageCase: buildStageAuthoredCase({
        test,
        // The RESOLVED steps, not `test.steps`: `resolveSteps` bridges legacy
        // `promptTurns`/probe cases into steps, and a legacy case carries no
        // `steps` of its own. Reading the raw field would drop every authored
        // assert step from `assertionCount` and report a widget-asserting case
        // as asserting nothing.
        ...(resolvedSteps.length ? { steps: resolvedSteps } : {}),
        turns: resolvedTest.promptTurns,
        caseNeedsModel,
      }),
      stageToolErrors: acc.pinnedToolErrors,
      iterationMetadataBase,
      ...(hostPolicy ? { hostPolicy } : {}),
      ...(toolSignals ? { toolSignals } : {}),
      ...(setupSignals ? { setupSignals } : {}),
      ...(setupSpans?.length ? { setupSpans } : {}),
      ...(setupAudit ? { setupAudit } : {}),
      injectOpenAiCompat,
      // D7: the per-iteration tool set the model actually chose between —
      // `prepared.allTools` (real MCP tools + meta-tools), not the
      // suite-level `_suiteTools` this runner otherwise ignores. Absent on
      // a model-free iteration (`prepared` stays null), where there is no
      // selection stage to explain anyway.
      // Narrowed to what progressive discovery actually advertised across
      // the turn, when it was enabled — see `narrowToolsToAdvertised`.
      ...(selectionToolsForFinish
        ? {
            selectionTools: selectionDiscoveryForFinish
              ? narrowToolsToAdvertised(
                  selectionToolsForFinish,
                  selectionDiscoveryForFinish.progressivePlan,
                  selectionDiscoveryForFinish.discoveryState,
                )
              : selectionToolsForFinish,
          }
        : {}),
    });
    // RE-READ THE DERIVED VERDICT so run totals agree with the persisted row.
    //
    // At `enforce` the iteration's result is the conjunction of the boolean
    // pipeline and the gating score rows, computed inside
    // `buildIterationFinishParams`. `evaluation.passed` still holds the
    // matcher's answer, and THAT is what `runEvalSuiteWithAiSdk` aggregates into
    // `summary.passed`/`failed`/`passRate` and what `passCriteria` is judged
    // against — so a strictness catch would persist `failed` on the iteration
    // while the run counted it a pass, and the pass rate would be inflated by
    // exactly the cases `enforce` exists to catch. Those catches are EXPECTED
    // during the soak, so this drift is reachable, not theoretical.
    //
    // Assigned AFTER the call, never before: the score rows derive the
    // `toolCalls:match` row from `evaluation.passed`, which must remain the
    // MATCHER's answer at derivation time.
    evaluation.passed = finishParams.passed;

    const incompleteSkillListing = !!capture?.setupFailure;
    await finalizeIterationWithBrowserArtifacts({
      browser,
      recorder,
      convexClient,
      convexAuthToken,
      finishParams: { ...finishParams, incompleteSkillListing },
    });

    return {
      incompleteSkillListing,
      creditsExhausted,
      ...(creditRecovery ? { creditRecovery } : {}),
      evaluation,
      iterationId: iterationId ?? undefined,
      ...(toolPolicyGate?.blocks.length
        ? { policyBlockCount: toolPolicyGate.blocks.length }
        : {}),
      ...(localInfraError ? { infraError: localInfraError } : {}),
      ...(finishParams.status === "left_recording" ? { leftRecording: true as const } : {}),
    };
  } catch (error) {
    // Rethrown, not swallowed: this iteration ran out of its own budget, and
    // `runIterationUnderBudget` is what records that. See
    // `isIterationBudgetAbort`.
    if (isIterationBudgetAbort(error, abortSignal) || abortSignal?.aborted === true) {
      await finishLocalIterationPhases(phases, { notRun: "Not run: the iteration didn't finish.", releaseAgentBox: releaseLocalEvalBox }, iterationMetadataBase);
    }
    if (isIterationBudgetAbort(error, abortSignal)) throw error;
    // A stop can surface as a throw rather than a cooperative return: the
    // consumer rethrows the signal's reason, which is whatever the canceller
    // passed — an `AbortError` from the platform, or a plain `Error` from the
    // stream route. Read the SIGNAL, not just the error's name: without that,
    // a client stop fell through to the generic failure path below and was
    // recorded as a failed trial, blaming the run for something a person did.
    if (
      abortSignal?.aborted === true ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      logger.debug("[evals] streaming iteration aborted due to cancellation");
      await markIterationStopped({
        runBackend,
        iterationId,
        attemptId: iterationId
          ? recorder?.executionAttemptIdFor?.(iterationId)
          : undefined,
        abortSignal,
      });
      // Force passed:false (see the non-stream runner) so an all-pinned case
      // can't score a pass on abort.
      return {
        evaluation: {
          ...evaluateMultiTurnResults(
            promptTurns,
            acc.toolsCalledByPrompt,
            test.isNegativeTest,
            test.matchOptions,
          ),
          passed: false,
        },
        iterationId,
      };
    }

    // `httpStatus` is the one provider fact the strict Sentry boundary keeps;
    // it separates a bad key or quota (4xx) from a provider outage (5xx).
    logger.error("[evals] streaming iteration failed", error, {
      httpStatus: acc.stepErrorEvidence?.httpStatus,
    });

    // A prep failure fires before the stamp is written; the failed rewrite
    // trial still has to say which experiment it belonged to, or the report
    // cannot tell it apart from a trial that was never part of one.
    if (
      toolDescriptionOverride &&
      !iterationMetadataBase.descriptionExperiment
    ) {
      stampDescriptionExperiment(
        iterationMetadataBase,
        toolDescriptionOverride,
        false,
      );
    }

    let errorMessage: string | undefined = undefined;
    let errorDetails: string | undefined = undefined;

    if (error instanceof Error) {
      errorMessage = error.message || error.toString();

      const responseBody = (error as any).responseBody;
      if (responseBody && typeof responseBody === "string") {
        errorDetails = providerErrorDetails(responseBody);
      }
    } else if (typeof error === "string") {
      errorMessage = error;
    } else {
      errorMessage = String(error);
    }
    // A provider's error message can echo the request's key, like its body;
    // this text is streamed and stored on the iteration.
    errorMessage = redactSecretShapes(errorMessage);

    const failAt = Date.now();
    if (acc.activeTraceCtx) {
      finalizeAiSdkTraceOnFailure(acc.activeTraceCtx, failAt, {
        completedStepCount: acc.activeCompletedStepCount,
        lastStepEndedAt: acc.activeTraceCtx.lastStepClosedEndAt,
        modelId: test.model,
        promptIndex: acc.activePromptIndex >= 0 ? acc.activePromptIndex : 0,
      });
      acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
    }
    appendPartialToolCallsToPrompt({
      toolsCalledByPrompt: acc.toolsCalledByPrompt,
      promptIndex: acc.activePromptIndex,
      partialResponseMessages: acc.activePartialResponseMessages,
      accountRouting,
    });
    const failMessages =
      acc.activePromptInputMessages.length > 0
        ? acc.activeCompletedStepCount > 0 ||
          acc.activePartialResponseMessages.length > 0
          ? [
              ...acc.activePromptInputMessages,
              ...acc.activePartialResponseMessages,
            ]
          : acc.activePromptInputMessages
        : acc.conversationMessages;
    const evaluation = evaluateMultiTurnResults(
      promptTurns,
      acc.toolsCalledByPrompt,
      test.isNegativeTest,
      test.matchOptions,
      // The failures the verdict path grades with, so a retried attempt reads
      // as a retry in this failed iteration's turn summaries too.
      {
        toolErrors: extractToolErrors({
          messages: failMessages,
          spans: acc.capturedSpans,
        }),
      },
    );
    // Suite summary aggregates `evaluation.passed` (see runEvalSuiteWithAiSdk).
    // The persisted iteration is hard-coded `passed: false` below, but the
    // returned evaluation could still report `passed: true` on negative tests
    // or tests with no expected tools when the catch fires before any tools
    // are called — that would inflate suite-pass counts. Force false here so
    // the persisted and returned verdicts agree.
    evaluation.passed = false;
    const promptTraceSummaries = buildPromptTraceSummaries(evaluation);
    const widgetSnapshots = await captureMcpAppWidgetSnapshots({
      injectOpenAiCompat,
      messages: failMessages,
      mcpClientManager,
      uploadTarget: evalSnapshotUploadTarget(bearerForCleanup(convexAuthToken), iterationId),
    });

    // PR6: SSE failure signal only in streaming mode (batch has no emit).
    if (emit) {
      emit(
        buildTraceSnapshotEvent({
          turnIndex: acc.activePromptIndex >= 0 ? acc.activePromptIndex : 0,
          ...(acc.activeCompletedStepCount > 0
            ? { stepIndex: acc.activeCompletedStepCount - 1 }
            : {}),
          snapshotKind: "failure",
          messages: withSystemPrefix(failMessages),
          spans: acc.capturedSpans,
          actualToolCalls: routeToolCalls(
            extractToolCallsFromConversation({ messages: failMessages }),
            accountRouting,
          ),
          usage: copyUsageTotals(acc.accumulatedUsage),
          prompts: promptTraceSummaries,
        }),
      );
      emit({
        type: "error",
        message: errorMessage ?? "Eval iteration failed",
        details: errorDetails,
      });
    }

    const failStatus =
      iterationMetadataBase.timeout &&
      typeof iterationMetadataBase.timeout === "object" &&
      "clock" in iterationMetadataBase.timeout &&
      iterationMetadataBase.timeout.clock === "sandboxCapacity" ||
      iterationSetupFailed(iterationMetadataBase)
        ? ("setup_failed" as const)
        : ("failed" as const);
    const failGrading = (await finishLocalIterationPhases(phases, { notRun: failStatus === "setup_failed" ? "Not run: setup failed." : "Not run: the iteration didn't finish.", releaseAgentBox: releaseLocalEvalBox }, iterationMetadataBase)) ?? test.codeGradingNotRun;
    // The throw already records `failed`; a typed provider failure also
    // carries `infraError`, which is what excludes and refunds it.
    const failInfraError =
      failStatus === "failed"
        ? resolveIterationInfraError(
            {
              iterationError: errorMessage ?? acc.iterationError,
              timeout: iterationMetadataBase.timeout,
              errorInfra: acc.stepErrorEvidence,
            },
            byokEndpointOwnership(modelDefinition.provider),
          )
        : undefined;
    // This rail runs on the customer's own key, so a provider's "insufficient
    // credits" is their provider balance, not MCPJam's: it must not stop the
    // run as out of MCPJam credits.
    const creditRefusal = { message: errorMessage, details: errorDetails };
    const stopRefusal =
      acc.stepErrorEvidence?.source !== "provider_call"
        ? runStopRefusal(creditRefusal)
        : undefined;
    const creditsExhausted = stopRefusal !== undefined;
    const creditRecovery = stopRefusal?.recovery;
    if (creditRecovery) iterationMetadataBase.creditRecovery = creditRecovery;
    // PR (this change): the resolved system prompt now flows through
    // `appendEvalTurnTrace.systemPrompt`. Same threading as the
    // success path.
    const failParams = buildIterationFinishParams({
      iterationId,
      ...(failGrading ? { codeGrading: failGrading } : {}),
      // The same platform rows a finished iteration declares, so this case's
      // evaluation config does not change between iterations of one run.
      platformGates: {
        failOnToolError: failsOnToolError(
          advancedConfig,
          test.acceptancePolicy,
        ),
        trace: { messages: failMessages, spans: acc.capturedSpans },
        pinnedToolErrors: acc.pinnedToolErrors,
        iterationError: errorMessage ?? acc.iterationError ?? "iteration failed",
        // Whatever the widget checks had already found, so the row still says
        // why when a later step (finalization included) is what threw.
        scriptedCheckFailures: [
          ...browser.scriptedCheckFailures,
          ...stepScriptedFailures,
        ],
      },
      // The case's checks: a finished iteration declares them, and one case
      // can't report two evaluation configs in a run. As measured when the
      // verdict ran before the failure; unmeasured only when it never did.
      predicateResults:
        measuredPredicateResults ??
        (effectivePredicates ?? []).map((predicate): PredicateResult => ({
          predicate,
          passed: false,
          status: "error",
          reason: "the iteration failed before this check ran",
        })),
      // Same as the success path: carry the layer when the driver could tell.
      // This branch is the one a model-call failure most often ends on, so
      // omitting it here would leave the fix half-applied.
      ...(acc.stepErrorSource
        ? { stepError: { source: acc.stepErrorSource } }
        : {}),
      ...(runId !== null ? { runId: String(runId) } : {}),
      ...(gradingMode ? { gradingMode } : {}),
      scoreMatchOptions: scoreMatchOptionsFor(test.matchOptions, promptTurns),
      ...(test.isNegativeTest ? { isNegativeTest: true } : {}),
      passed: false,
      evaluation,
      usage: copyUsageTotals(acc.accumulatedUsage),
      messages: localTraceMessages(acc, failMessages),
      // Gated exactly as on the success path: a model-free case carries a
      // DISPLAY-ONLY sentinel, and a case that throws mid-iteration must not be
      // attributed to a model it never called just because it failed rather
      // than finished.
      ...(caseNeedsModel ? { modelId: test.model } : {}),
      ...(streamEnhancedSystemPromptForPersist
        ? { systemPrompt: streamEnhancedSystemPromptForPersist }
        : {}),
      ...(skillsAtTurnForPersist
        ? { skillsAtTurn: skillsAtTurnForPersist }
        : {}),
      spans: acc.capturedSpans,
      requestPayloads: acc.requestPayloads,
      prompts: promptTraceSummaries,
      ...(widgetSnapshots ? { widgetSnapshots } : {}),
      // PR 9: browser artifacts collected before the failure still persist.
      widgetRenderObservations: browser.widgetRenderObservations,
      browserInteractionSteps: browser.browserInteractionSteps,
      status: failStatus,
      ...(failInfraError ? { infraError: failInfraError } : {}),
      startedAt: runStartedAt,
      ...(toolPolicyGate?.blocks.length
        ? { policyBlocks: toolPolicyGate.blocks }
        : {}),
      ...(toolPolicyGate?.warnings.length
        ? { policyWarnings: toolPolicyGate.warnings }
        : {}),
      ...(toolPolicyGate ? { toolPolicy: toolPolicyGate.policy } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
      ...(errorDetails ? { errorDetails } : {}),
      stageCase: buildStageAuthoredCase({
        test,
        // The RESOLVED steps, not `test.steps`: `resolveSteps` bridges legacy
        // `promptTurns`/probe cases into steps, and a legacy case carries no
        // `steps` of its own. Reading the raw field would drop every authored
        // assert step from `assertionCount` and report a widget-asserting case
        // as asserting nothing.
        ...(resolvedSteps.length ? { steps: resolvedSteps } : {}),
        turns: resolvedTest.promptTurns,
        caseNeedsModel,
      }),
      stageToolErrors: acc.pinnedToolErrors,
      iterationMetadataBase,
      ...(hostPolicy ? { hostPolicy } : {}),
      ...(toolSignals ? { toolSignals } : {}),
      ...(setupSignals ? { setupSignals } : {}),
      ...(setupSpans?.length ? { setupSpans } : {}),
      ...(setupAudit ? { setupAudit } : {}),
      injectOpenAiCompat,
      // D7: the per-iteration tool set the model actually chose between —
      // `prepared.allTools` (real MCP tools + meta-tools), not the
      // suite-level `_suiteTools` this runner otherwise ignores. Absent on
      // a model-free iteration (`prepared` stays null), where there is no
      // selection stage to explain anyway.
      // Narrowed to what progressive discovery actually advertised across
      // the turn, when it was enabled — see `narrowToolsToAdvertised`.
      ...(selectionToolsForFinish
        ? {
            selectionTools: selectionDiscoveryForFinish
              ? narrowToolsToAdvertised(
                  selectionToolsForFinish,
                  selectionDiscoveryForFinish.progressivePlan,
                  selectionDiscoveryForFinish.discoveryState,
                )
              : selectionToolsForFinish,
          }
        : {}),
    });

    await finalizeIterationWithBrowserArtifacts({
      browser,
      recorder,
      convexClient,
      convexAuthToken,
      finishParams: failParams,
    });
    return {
      creditsExhausted,
      ...(creditRecovery ? { creditRecovery } : {}),
      evaluation,
      iterationId: iterationId ?? undefined,
      ...(toolPolicyGate?.blocks.length
        ? { policyBlockCount: toolPolicyGate.blocks.length }
        : {}),
      ...(failInfraError ? { infraError: failInfraError } : {}),
    };
  } finally {
    // Tear down the per-iteration eval sandbox (idempotent; GC reaps any miss).
    // FORGET, not collect — and the difference is deliberate. This runner is
    // the local-BYOK path: its box is TERMINAL ONLY (see the provisioning
    // comment above), so a hosted browser can never be advertised here and
    // there is never a recording to take off it. And the finalize on the
    // success path has ALREADY run by the time this `finally` fires, so a
    // video collected here would have nowhere to go — it would be read off
    // the box at some cost and then dropped, silently. Dropping the registry
    // entry instead keeps a stray take from outliving its box; if this
    // runner ever does bind a hosted browser, the collect belongs before the
    // finalize, the way the hosted runner does it.
    await releaseLocalEvalBox();
    // PR 9: tear down the harness (and its headless Chromium, if launched) on
    // success, failure, OR mid-stream abort. No-op when never constructed.
    await browser.dispose();
  }
};

// PR6: the single hosted iteration runner for BOTH quick-run modes. `emit`
// present ⇒ streaming (buildSinks wires SSE into driveHostedEvalTurn); absent ⇒
// batch (no buildSinks → driveHostedEvalTurn runs headless). Replaces the
// runIterationViaBackendWithBrowser + streamIterationViaBackendWithBrowser pair.
const runHostedIterationWithBrowser = async (
  {
    harnessDeadlineAt,
    harnessExecutionTarget,
    test,
    runIndex,
    budgets,
    iterationDeadlineAt = Date.now() + budgets.unitTimeoutMs,
    sandboxWait,
    // Suite-level raw set retained for `toolSignals`; per-iteration tool prep
    // is delegated to prepareChatV2 below.
    tools: _suiteTools,
    selectedServers,
    mcpClientManager,
    recorder,
    testCaseId,
    // PR 5b: `convexHttpUrl` is in the `RunIterationBackendParams` type
    // (shared with the non-stream runner + the iterative path) but
    // unused here — `runAssistantTurn` owns the Convex `/stream` fetch
    // and reads its base URL from `CONVEX_HTTP_URL` env / the configured
    // chat-orchestration helpers. Kept on the params type so the caller
    // shape stays uniform across runners.
    convexAuthToken,
    modelId,
    modelDefinition,
    endpointPath = "/stream",
    extraBodyFields,
    modelSelection,
    modelSource,
    extraHeaders,
    convexClient,
    runBackend,
    runId,
    abortSignal,
    runLiveness,
    emit,
    compareRunId,
    toolDescriptionOverride,
    precreatedIterationId,
    onIterationStarted,
    injectOpenAiCompat,
    hostPolicy,
    gradingMode,
    toolSignals,
    setupSignals,
    setupSpans,
    setupAudit,
    suiteHostConfig,
    evalHostConfigId,
    harnessRuntimeVenue,
    orgModelConfigTarget,
    // Pinned reproducible-env id lives on the run environment; drives per-
    // iteration eval-sandbox provisioning + the bash tool (hosted parity with
    // the local runner).
    environment,
    projectEnvironmentId,
    projectEnvironmentUnresolvedReason,
    pinnedSkillSource,
    tasks,
    toolPolicy,
    toolAnnotations,
    toolPolicyWarnings,
    benchmarkWriteGuard,
    effectiveSettings,
  }: RunIterationBackendParams & {
    emit?: StreamEmit;
  },
  browser: BrowserSessionContext,
  browserWebmcp: boolean,
): Promise<EvalIterationOutcome> => {
  const toolCallTimeoutForServer = evalToolCallTimeoutForServer(
    budgets,
    buildHostConnectionPins(suiteHostConfig ?? {}, WEB_CALL_TIMEOUT_MS).requestTimeoutByServerId,
  );
  const resolvedTest = resolveEvalTestCase(test);
  assertNoStoredAdvancedReasoningEffort(resolvedTest.advancedConfig);
  const toolPolicyGate = resolveEnforcementGate({
    ...(toolPolicy ? { toolPolicy } : {}),
    ...(benchmarkWriteGuard ? { benchmarkWriteGuard } : {}),
    ...((testCaseId ?? test.testCaseId)
      ? { testCaseId: testCaseId ?? test.testCaseId }
      : {}),
    runIndex,
    annotations: toolAnnotations ?? new Map(),
    ...(toolPolicyWarnings ? { warnings: toolPolicyWarnings } : {}),
  });
  browser.setWidgetToolCallPolicy(evalWidgetServerCall(toolPolicyGate, mcpClientManager, toolCallTimeoutForServer));

  // A web client's turns act as the run's owner on the accounts it froze.
  let webClientRun: WebClientRunContext | undefined;
  /** Set when a web client's run could not be read; the iteration stops on it. */
  let webClientRunUnread: string | undefined;
  // Check if run was cancelled before starting iteration
  if (runId !== null) {
    try {
      const currentRun = await runBackend.readRun({ runId });
      const fromRow = webClientRunOfEvalRun({
        harness: harnessOfHostConfig(suiteHostConfig),
        runId,
        run: currentRun,
      });
      if (fromRow === null) webClientRunUnread = WEB_CLIENT_RUN_UNREAD;
      else webClientRun = fromRow;
      if (currentRun?.status === "cancelled") {
        return {
          // A cancelled / deleted-run iteration never executed — never score it
          // as passed. evaluateMultiTurnResults returns passed:true for an
          // all-pinned case with no calls, so override explicitly.
          evaluation: {
            ...evaluateMultiTurnResults(
              resolvedTest.promptTurns,
              [],
              test.isNegativeTest,
              test.matchOptions,
            ),
            passed: false,
          },
          iterationId: undefined,
        };
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      if (
        errorMessage.includes("not found") ||
        errorMessage.includes("unauthorized")
      ) {
        return {
          // A cancelled / deleted-run iteration never executed — never score it
          // as passed. evaluateMultiTurnResults returns passed:true for an
          // all-pinned case with no calls, so override explicitly.
          evaluation: {
            ...evaluateMultiTurnResults(
              resolvedTest.promptTurns,
              [],
              test.isNegativeTest,
              test.matchOptions,
            ),
            passed: false,
          },
          iterationId: undefined,
        };
      }
      // Without the run's row a web client's turn would act as this
      // request's bearer on the project's default account, not as the run's
      // owner on the accounts the run froze, so it never starts.
      if (isWebClientRuntimeId(harnessOfHostConfig(suiteHostConfig))) {
        logger.warn("[evals] a web client iteration could not read its run", {
          runId,
          error: errorMessage,
        });
        webClientRunUnread = WEB_CLIENT_RUN_UNREAD;
      }
    }
  }

  const {
    query,
    expectedToolCalls,
    expectedOutput,
    promptTurns,
    advancedConfig,
  } = resolvedTest;
  /** Set by attachment seeding below; applied to the executed steps. */
  let attachmentsNote: string | null = null;
  // PR 4d of the engine consolidation: same resolver shape as
  // `runIterationWithAiSdk` above — suite hostConfig provides defaults,
  // per-case `advancedConfig` overrides win. `withHostContextSystemPrompt`
  // applies {{var}} substitution on the resolved value.
  const resolvedExecution = resolveExecutionContext({
    hostConfig: suiteHostConfig ?? null,
    overrides: {
      systemPrompt:
        typeof advancedConfig?.system === "string"
          ? advancedConfig.system
          : undefined,
      temperature:
        typeof advancedConfig?.temperature === "number"
          ? advancedConfig.temperature
          : undefined,
    },
    precedence: "override-wins",
  });
  assertNativeDiscovery({ required: resolvedExecution.requireNativeToolDiscovery });
  const turnSkills = iterationTurnSkills({
    pinnedSkillSource,
    execution: resolvedExecution,
    modelContextTokens: modelDefinition.contextLength,
    harnessTurnsReport: true,
  });
  const systemPrompt = withHostContextSystemPrompt(
    resolvedExecution.systemPrompt,
    test.hostConfigOverride?.hostContext as Record<string, unknown> | undefined,
  );
  // A case with a saved selection sends the settings resolved once for it:
  // the top-level temperature the backend prefers is then the SAME value the
  // forwarded selection resolves to, never a host default that contradicts
  // it. A legacy case keeps host/override.
  const temperature = effectiveSettings
    ? effectiveSettings.temperature
    : resolvedExecution.temperature;
  const toolChoice = normalizeToolChoice(advancedConfig?.toolChoice);

  const messageHistory: ModelMessage[] = [];
  browser.setWorkspacePresentation?.(() => projectWorkspaceTranscript(messageHistory, test.hostConfigOverride?.hostContext ?? suiteHostConfig?.hostContext, workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride)));
  /**
   * The TRACE transcript — `messageHistory`'s evidence-enriched twin (see the
   * acc contract on `DriveHostedEvalTurnParams`). Persisted and gate-read in
   * place of the model transcript only under the run's frozen evidence
   * decision; element-identical to `messageHistory` whenever capture is off,
   * which is what keeps an off run byte-equivalent.
   */
  const traceMessageHistory: ModelMessage[] = [];
  const traceMessagePromptIndices = new Map<ModelMessage, number>();
  const toolsCalledByPrompt: ToolCall[][] = [];
  const iterationCalls = trackIterationCalls(mcpClientManager);
  const runStartedAt = Date.now();
  const iterationMetadataBase: IterationMetadataBase = {};
  if (promptTurns.length > 1) {
    iterationMetadataBase.multiTurn = true;
  }
  if (runId === null && compareRunId) {
    iterationMetadataBase.compareRunId = compareRunId;
    if (hostPolicy?.namedHostId) {
      iterationMetadataBase.quickRunNamedHostId = hostPolicy.namedHostId;
    }
  }
  const resolvedSteps = resolveSteps(test);

  const iterationParams = {
    namedHostId: hostPolicy?.namedHostId,
    ...(harnessRuntimeVenue === "local"
      ? { runtimeVenue: "local" as const, localHarnessId: localHarnessIdOf(harnessOfHostConfig(suiteHostConfig)) }
      : {}),
    testCaseId: test.testCaseId ?? testCaseId,
    testCaseSnapshot: {
      title: test.title,
      query,
      provider: test.provider,
      model: test.model,
      runs: test.runs,
      expectedToolCalls,
      isNegativeTest: test.isNegativeTest,
      expectedOutput,
      ...(test.intent !== undefined ? { intent: test.intent } : {}),
      steps: resolvedSteps,
      advancedConfig,
      matchOptions: test.matchOptions,
      hostConfigOverride: test.hostConfigOverride,
    },
    iterationNumber: runIndex + 1,
    startedAt: runStartedAt,
    executionType: resolvedExecution.harness
      ? ("harness" as const)
      : ("model" as const),
    ...(resolvedExecution.harness &&
    isHarnessId(resolvedExecution.harness) &&
    getHarnessAdapter(resolvedExecution.harness).mcpNativeDelivery !==
      "web-connector"
      ? { requireRuntimeStartAck: true }
      : {}),
  };

  const iterationId = precreatedIterationId
    ? precreatedIterationId
    : recorder
      ? await recorder.startIteration(iterationParams)
      : await createIterationDirectly(runBackend, {
          ...iterationParams,
          // A hosted harness box is keyed to this row (see the param).
          ...(resolvedExecution.harness && !harnessExecutionTarget
            ? { requireRecord: true }
            : {}),
        });
  if (iterationId) onIterationStarted?.(iterationId);
  let gradingFiles: Awaited<ReturnType<typeof collectDeclaredGradingFiles>>;
  // EFTW-90: the run's frozen iteration setup, grading and cleanup.
  const phases = iterationPhaseContext({
    sandboxWait,
    config: recorder?.codeGrading,
    runId,
    iterationId,
    caseId: test.testCaseId ?? testCaseId,
    bearer: () => bearerNow(convexAuthToken),
    deadlineAt: iterationDeadlineAt,
    ...(abortSignal ? { signal: abortSignal } : {}),
  });

  // Adopt the chat-side tool/system/temperature pipeline. Same change as the
  // local-AI-SDK runner: pulls in skill tools, progressive-discovery meta-
  // tools, the harness tool-name check, and the assembled system prompt. The
  // backend path serializes `prepared.allTools` to `toolDefs` below and
  // executes them locally on tool-call events. Run AFTER iteration creation
  // and inside a try/catch so prep failures persist as a failed iteration row
  // rather than rejecting the test case with no iteration record.
  //
  // PR 4d review fix (Codex P2 / Cursor Medium): hoisted up-front (above
  // the `prepareChatV2` try) so the catch path and the assignment
  // inside the try are both in scope. Stays `undefined` if prepareChatV2
  // throws — the setup-failure persistence path doesn't need a system
  // prefix.
  let backendEnhancedSystemPromptForPersist: string | undefined = undefined;
  // The turns' `skillsAtTurn` rows, set once `prepareChatV2` has prepared the turn.
  let skillsAtTurnForPersist: Array<Record<string, unknown>> | undefined;
  // PR 5a folds in the deferred 4d Cursor-Low fix: mid-run SSE
  // snapshot events (`buildTraceSnapshotEvent`) in this streaming
  // backend variant read from `messageHistory` directly. PR 4d
  // round 2 added a `withSystemPrefix` closure to
  // `streamIterationWithAiSdk` but deferred the equivalent here.
  // The full runner-engine collapse stays for PR 5b; the
  // snapshot-prefix shape is small and isolated, so it folds into
  // PR 5a alongside the local stream rewrite. Closes the
  // "live-on-main UI gap" risk entry in unification.md.
  const withSystemPrefix = (msgs: ModelMessage[]): ModelMessage[] =>
    backendEnhancedSystemPromptForPersist
      ? [
          {
            role: "system",
            content: backendEnhancedSystemPromptForPersist,
          },
          ...msgs,
        ]
      : msgs;
  // Same shape as the non-stream backend runner: suite hostConfig
  // `builtInToolIds` resolve via the shared registry, billed against the
  // project target the org-BYOK/jam billing paths derive.
  const builtInTarget = resolveOrgTargetForEval(test, orgModelConfigTarget);
  // Unattended: nothing here can pause to ask, so the run's DECLARED policy is
  // the only thing that can authorize browser tools. Absent or malformed ⇒
  // undefined ⇒ they are not advertised at all (fail-closed).
  const browserApprovalDelivery = browserApprovalDeliveryFor(
    resolvedExecution.browserToolPolicy,
    { source: "evals-runner" },
  );
  // RESOLVED AFTER THE BOX, not before.
  //
  // A browser binds to the run's OWN sandbox, and the binding reaches the
  // resolver on `ctx` — so the tools cannot be built until the box exists.
  // This used to run here, unconditionally, which is why it is a thunk rather
  // than a value: the one call site below is inside the try that turns a
  // provisioning failure into a cleanly recorded failed iteration.
  type EvalBoxBinding = {
    sandboxId: string;
    sandboxRowId: string;
    runtimeKind: "terminal" | "desktop-browser";
    workdir?: string;
  };
  const buildBuiltInTools = async (
    sandboxBinding?: EvalBoxBinding,
    // The desktop paired with a pinned shell box; Browser alone runs there.
    browserSandboxBinding?: EvalBoxBinding,
  ) => {
    const browserBox = browserSandboxBinding ?? sandboxBinding;
    // WHAT THE RUN'S OWN PAGE OFFERS. Read from the box this iteration
    // provisioned, never the project computer: an unattended run drives a
    // disposable desktop nothing else can reach, and asking about the project's
    // would answer for a different browser entirely.
    //
    // Read-only and fail-empty (see `peekPageTools`), and skipped altogether
    // unless the run declared a browser policy — an eval with no browser must
    // not pay a daemon round trip to discover it has no browser.
    const pageToolsSnapshot = pageToolsSnapshotFrom(
      browserWebmcp && browserBox?.runtimeKind === "desktop-browser" && browserApprovalDelivery
        ? await peekPageToolsForChatTurn({
            builtInToolIds: resolvedExecution.builtInToolIds,
            browserToolId: BROWSER_BUILT_IN_TOOL_ID,
            firstClass: webmcpPageToolsMode() === "first_class",
            // An eval is never a harness turn for this purpose: it either has
            // the hosted loop or it has no page tools at all, and the flag
            // below decides which.
            isHarnessTurn: Boolean(resolvedExecution.harness),
            hasV1PageTools: false,
            engine: "hosted",
            ...(builtInTarget && "projectId" in builtInTarget
              ? { projectId: builtInTarget.projectId }
              : { projectId: undefined }),
            bearer: bearerNow(convexAuthToken),
            sandboxRowId: browserBox.sandboxRowId,
            // A cancelled run must not sit out the peek's full deadline before
            // its cancellation takes effect.
            ...(abortSignal ? { signal: abortSignal } : {}),
          })
        : undefined,
    );
    // Secrets the browser may type. They are substituted inside the daemon and
    // never become env vars; the box itself still receives none.
    const browserSecrets = browserApprovalDelivery
      ? await resolveBrowserSecrets({
          bearer: bearerNow(convexAuthToken),
          ...(builtInTarget && "projectId" in builtInTarget
            ? { projectId: builtInTarget.projectId }
            : {}),
          ...(projectEnvironmentId
            ? { environmentId: projectEnvironmentId }
            : {}),
        })
      : [];
    return resolveHostTools(
      { builtInToolIds: resolvedExecution.builtInToolIds },
      builtInTarget && "projectId" in builtInTarget
        ? {
            authHeader: () => bearerNow(convexAuthToken),
            projectId: builtInTarget.projectId,
            requireToolApproval: appliedToolApproval(
              "eval",
              resolvedExecution.requireToolApproval,
            ),
            ...(browserApprovalDelivery ? { browserApprovalDelivery } : {}),
            ...(browserSecrets.length > 0
              ? {
                  browserSecrets,
                  onBrowserSecretDelivered: () => {
                    void markRuntimeSecretsDelivered(bearerNow(convexAuthToken), {
                      projectId: builtInTarget.projectId,
                      ...(projectEnvironmentId
                        ? { environmentId: projectEnvironmentId }
                        : {}),
                      secretCount: browserSecrets.length,
                    });
                  },
                }
              : {}),
            // Names THIS iteration, so an unattended browser gets a profile no
            // other iteration of this suite can reach. The suite's project is
            // not enough: iterations run concurrently against it.
            ...(iterationId ? { runKey: iterationId } : {}),
            ...(resolvedExecution.browserProfileId
              ? { browserProfileId: resolvedExecution.browserProfileId }
              : {}),
            ...(iterationId
              ? {
                  browserSessionScope: {
                    kind: "eval_iteration" as const,
                    sessionId: String(iterationId),
                  },
                }
              : {}),
            // Tag browser ledger rows with the iteration they belong to.
            ...(iterationId
              ? { browserCorrelation: { iterationId: String(iterationId) } }
              : {}),
            // The trusted binding to THIS iteration's box. It reaches the
            // resolver on `ctx`, never on the host config, so nothing in a
            // member-readable snapshot can forge one.
            ...(sandboxBinding ? { sandboxBinding } : {}),
            ...(browserSandboxBinding ? { browserSandboxBinding } : {}),
            browserWebmcp,
            ...(pageToolsSnapshot
              ? { browserPageTools: pageToolsSnapshot }
              : {}),
          }
        : null,
    );
  };
  let builtInTools: ReturnType<typeof resolveHostTools>;
  // ── Harness execution inputs, resolved once per iteration.
  //
  // Both are cheap and harness-gated: `resolveWebAuthorizedHarnessStrategy`
  // only makes a deploy-topology decision, and the pinned-skill projection is a
  // map over an already-fetched list. Resolving them here (rather than inside
  // the turn) keeps the decision with the run's other frozen inputs.
  //
  // An eval run builds an ephemeral authorized manager exactly as the hosted
  // chat routes do, so it is a WEB-authorized plane request and resolves the
  // same strategy they do. Deriving a different one here is how a sandbox ends
  // up pointed at the wrong manager.
  const harnessMcpProxy = resolvedExecution.harness
    ? resolveWebAuthorizedHarnessStrategy()
    : undefined;
  // D4b: a harness runs its MCP calls itself, in a sandbox, against the
  // generated `.mcp.json` — no in-process tool map exists to wrap, so the
  // decision travels to the MCP proxy sealed inside the proxy token and is
  // applied there. Harness-gated: the emulated path stays on the in-process
  // gate alone.
  const harnessToolPolicy =
    resolvedExecution.harness && toolPolicy
      ? buildHarnessToolPolicySnapshots({
          policy: toolPolicy,
          serverIds: selectedServers,
          annotations: toolAnnotations ?? new Map(),
        })
      : undefined;
  // Reproducible-eval sandbox for this hosted iteration (parity with the local
  // runner). Provisioned inside the prepareChatV2 try so a failure records a
  // clean failed iteration; released right after the agent run below.
  let evalBox: HarnessBox | null = null;
  /**
   * The video the hosted browser recorded, if this iteration used one.
   *
   * Closed over rather than returned, because the box is released from three
   * different exits (the run's own `finally`, a setup failure's catch, and the
   * agent-run `finally`) and the file has to come off the box at whichever one
   * fires first — after the release there is nothing left to read.
   */
  let hostedRecording: HostedRecording | null = null;
  const releaseEvalBox = async (sandboxRowId: string): Promise<void> => {
    // Collect BEFORE the release — after it there is nothing left to read —
    // and release REGARDLESS of how the collect went. Both facts live in the
    // helper, which is where they are tested: a collector that throws or
    // hangs past its bound yields no video and the box is released on the
    // same schedule, because a box that outlives its iteration costs money
    // until the GC cron reaps it and no video is worth that.
    const collected = await collectHostedRecordingThenRelease({
      sandboxRowId,
      release: () => releaseEvalSandbox({ sandboxRowId }),
    });
    hostedRecording = hostedRecording ?? collected;
  };
  const releaseEvalSandboxIfAny = async (): Promise<void> => {
    const box = evalBox;
    evalBox = null;
    // Stops the turn heartbeat, then runs `releaseEvalBox` above.
    await box?.release();
  };
  const startRefusal = iterationId ? recorder?.nativeStartRefusalFor?.(iterationId) : undefined;
  const nativeAttemptId = iterationId && (recorder
    ? recorder.executionAttemptIdFor?.(iterationId)
    : runId === null ? iterationId : undefined);
  let nativeHostConfigId: string | undefined;
  let prepared: PrepareChatV2Result;
  let capture: ReturnType<typeof previewSkillCapture>;
  let journeySkills: ReturnType<typeof journeySkillSession> | undefined;
  let evalAuthContext: RunAssistantTurnAuthContext;
  try {
    // First, so the failed read records as this iteration's setup failure
    // before anything is provisioned and before any turn reaches the vendor.
    if (startRefusal) throw startRefusal;
    // A headless run has no backend row to admit; its recorder names the ids.
    if (iterationParams.requireRuntimeStartAck && headlessLocalHarness()) {
      nativeHostConfigId = iterationId ? recorder?.hostConfigIdFor?.(iterationId) : undefined;
    } else if (iterationParams.requireRuntimeStartAck) {
      nativeHostConfigId = await admitNativeEvalIteration({
        convexClient,
        iterationId,
        executionAttemptId: nativeAttemptId,
        hostConfigId: iterationId && recorder ? recorder.hostConfigIdFor?.(iterationId) : evalHostConfigId,
        localTarget: harnessExecutionTarget,
      });
    }
    if (webClientRunUnread) throw new Error(webClientRunUnread);
    throwIfDescriptionOverrideOnHarness(
      toolDescriptionOverride,
      resolvedExecution.harness,
    );

    // ── THE BOX FIRST, because the browser binds to it ──────────────────────
    //
    // Provisioning used to happen after `prepareChatV2`, which was fine while
    // the only consumer was `bash` (injected out-of-band into `allTools`). A
    // browser rides the tool REGISTRY, and the registry needs the binding on
    // `ctx` — so the box has to exist before the tools are resolved.
    //
    // Still inside this try, so a provisioning failure records a clean failed
    // iteration rather than an unhandled throw.
    const pinnedEnvironmentId = (
      environment as { computerEnvironmentId?: string } | undefined
    )?.computerEnvironmentId;
    const sandboxNeed = needsEphemeralEvalSandbox({
      pinnedEnvironmentId,
      harness: resolvedExecution.harness,
      builtInToolIds: resolvedExecution.builtInToolIds,
      browserToolPolicy: resolvedExecution.browserToolPolicy,
      // The SAME two gates `resolveHostTools` reads a moment later. Without
      // them this books a desktop box the resolver then refuses to hand any
      // tool to — paid, idle, and for the whole iteration.
      hostedBrowserAvailable: hostedBrowserAdvertisable(),
      runId,
    });
    if (harnessExecutionTarget) {
      assertLocalHarnessCapabilities({ builtInToolIds: resolvedExecution.builtInToolIds, computerEnvironmentId: pinnedEnvironmentId, browserToolPolicy: resolvedExecution.browserToolPolicy, harnessId: resolvedExecution.harness });
      assertLocalHarnessCapabilities({ codeGradingFeatures: localRunUnsupportedCodeGrading(recorder?.codeGrading), harnessId: resolvedExecution.harness });
      if (runId && !headlessLocalHarness()) {
        const attachments = await resolveEvalRunAttachments({ bearer: bearerNow(convexAuthToken), runId: String(runId), signal: abortSignal });
        if (!attachments.ok) throw new Error("Could not verify this run's attachment requirements");
        assertLocalHarnessCapabilities({ hasAttachments: attachments.value.cases.some(entry => entry.attachments.length > 0), harnessId: resolvedExecution.harness });
      }
    }
    if (sandboxNeed.needed && !harnessExecutionTarget) {
      const unavailable = harnessBoxUnavailableReason(
        sandboxNeed.runtimeKind === "desktop-browser"
          ? "This eval's browser tools need a cloud computer"
          : pinnedEnvironmentId && runId
            ? "This eval needs its selected computer image"
            : "This eval's client needs a cloud computer",
      );
      if (unavailable) throw new Error(unavailable);
      if (!runId) {
        // SINGLE-CASE: the box is keyed to the iteration row and is only ever
        // a terminal, so refuse what it cannot carry before booting anything.
        if (!iterationId) {
          throw new Error(
            "This single-case harness run has no iteration record to key its " +
              "computer to, so it was refused rather than run on a personal " +
              "computer.",
          );
        }
        const singleCaseRefusal = singleCaseHarnessBoxRefusal({
          builtInToolIds: resolvedExecution.builtInToolIds,
          browserToolPolicy: resolvedExecution.browserToolPolicy,
          hostedBrowserAvailable: hostedBrowserAdvertisable(),
        });
        if (singleCaseRefusal) throw new Error(singleCaseRefusal);
      }
      const capacityBudgetMs = sandboxWait ? CASE_WAIT_MS : Math.min(
        EVAL_SANDBOX_CAPACITY_POLICY.totalBudgetMs,
        Math.max(0, iterationDeadlineAt - Date.now()),
      );
      const capacityStartedAt = Date.now();
      // The shared box holder: it keeps the box's idle clock running while the
      // iteration's turns do, so a long harness turn cannot outlive its box.
      const acquired = await acquireHarnessBox({
        // A single-case run has no suite run; its box is keyed to the
        // iteration, which `needsEphemeralEvalSandbox` only books for a
        // harness (so terminal).
        surface: runId ? "eval" : "single-case",
        provision: async () => {
          const result = await admitSandbox(sandboxWait, {
            timeoutMs: capacityBudgetMs,
            bearer: bearerNow(convexAuthToken),
            ...(runId
              ? {
                  runId: String(runId),
                  ...(iterationId ? { iterationId: String(iterationId) } : {}),
                  // Absent for a terminal box, so every request that predates
                  // desktops is byte-identical on the wire. `pairBrowser` lets
                  // a pinned image keep its own box beside the desktop.
                  ...(sandboxNeed.runtimeKind === "desktop-browser"
                    ? {
                        runtimeKind: "desktop-browser" as const,
                        pairBrowser: true,
                      }
                    : {}),
                }
              : { iterationId: String(iterationId) }),
            ...(abortSignal ? { signal: abortSignal } : {}),
          }, phases, (waitMs) => {
            if (harnessDeadlineAt !== undefined) harnessDeadlineAt += waitMs;
          });
          return result.ok
            ? {
                ok: true as const,
                box: {
                  sandboxRowId: result.value.sandboxRowId,
                  sandboxId: result.value.sandboxId,
                  // What ACTUALLY booted, read off the response rather than
                  // off the request: a reuse answers with the row's own kind.
                  ...(result.value.runtimeKind
                    ? { runtimeKind: result.value.runtimeKind }
                    : {}),
                  ...(result.value.workdir
                    ? { workdir: result.value.workdir }
                    : {}),
                  ...(result.value.browser
                    ? {
                        browser: {
                          sandboxRowId: result.value.browser.sandboxRowId,
                          sandboxId: result.value.browser.sandboxId,
                        },
                      }
                    : {}),
                },
              }
            : { ok: false as const, refusal: result };
        },
        release: releaseEvalBox,
        // The ITERATION signal. Past its budget grace the iteration is
        // abandoned and may never reach a release; the abort still stops the
        // heartbeat, so the box goes idle and the reaper takes it.
        ...(abortSignal ? { signal: abortSignal } : {}),
      });
      if (!acquired.ok) {
        const refusal = acquired.refusal;
        // Typed, as a harness setup step's failure is everywhere else, so the
        // backend's code (the native harness trial's) reaches the setup row.
        const httpStatus = httpStatusOrUndefined(refusal.status);
        const error = new HarnessInfraSetupError(
          describeEvalSandboxRefusal(refusal),
          {
            source: "sandbox_setup",
            ...(refusal.code ? { code: refusal.code } : {}),
            ...(httpStatus !== undefined ? { httpStatus } : {}),
          },
        );
        if (refusal.status === 503 && refusal.code === "at_capacity") {
          iterationMetadataBase.timeout = {
            clock: "sandboxCapacity",
            budgetMs: capacityBudgetMs,
            elapsedMs: Date.now() - capacityStartedAt,
          };
          Object.assign(error, {
            clock: "sandboxCapacity",
            timeout: iterationMetadataBase.timeout,
          });
        }
        throw error;
      }
      evalBox = acquired.box;
    }
    // NEVER A PERSONAL COMPUTER. A hosted harness turn with no box of its own
    // falls through to `resolveHarnessSandbox`, the acting member's computer.
    // Every path above boots one or throws; this is the last check before the
    // first turn, so a future gap fails here instead of running there. A web
    // client has no box and no such fallback: `runHarnessTurn` hands its turn
    // to the vendor's page before it resolves any sandbox.
    if (
      resolvedExecution.harness &&
      !isWebClientRuntimeId(resolvedExecution.harness) &&
      !harnessExecutionTarget &&
      !evalBox
    ) {
      throw new Error(
        "This eval runs on a harness but no disposable computer was " +
          "provisioned for it, so it was refused rather than run on a " +
          "personal computer.",
      );
    }
    const sandboxBinding =
      evalBox && sandboxNeed.needed
        ? {
            sandboxId: evalBox.binding.sandboxId,
            sandboxRowId: evalBox.binding.sandboxRowId,
            runtimeKind: evalBox.binding.runtimeKind,
            // `bash` roots at the box's workdir exactly as the harness does;
            // dropping it ran the two in different directories.
            ...(evalBox.binding.workdir
              ? { workdir: evalBox.binding.workdir }
              : {}),
          }
        : undefined;
    // A pinned image with a browser boots two boxes: shell, files and harness
    // stay on `sandboxBinding`, and Browser gets this desktop.
    const browserSandboxBinding = sandboxBinding
      ? evalBox?.browserBinding
      : undefined;
    // FAIL, do not downgrade. `resolveHostTools` suppresses `browser` for a
    // terminal binding, so a desktop request answered with a terminal box
    // would run the iteration with no browser tools at all and score it as an
    // ordinary result — the transcript reads as a model that never chose to
    // browse. A control plane that answers this way predates per-run desktops.
    // Throwing lands in the catch below, which releases the box and records a
    // failed iteration rather than a misleading passing one.
    if (
      sandboxNeed.runtimeKind === "desktop-browser" &&
      (browserSandboxBinding ?? sandboxBinding)?.runtimeKind !==
        "desktop-browser"
    ) {
      throw new Error(
        "This eval declares a browser tool policy, which needs a desktop " +
          "computer, but the control plane provisioned a terminal one — it " +
          "does not support per-run desktop boxes yet. Remove the browser " +
          "tool from this host config, or update the deployment.",
      );
    }
    builtInTools = await buildBuiltInTools(
      sandboxBinding,
      browserSandboxBinding,
    );

    const prepareTurn = (previewSkillTarget?: SuiteRunRecorder["previewSkillTarget"]) => prepareChatV2({
      ...(previewSkillTarget ? { previewSkillTarget, abortSignal } : {}),
      mcpClientManager,
      selectedServers,
      serverNames: serverNamesForEval(
        selectedServers,
        environment,
        recorder?.climbServerInstructionLabel,
      ),
      modelDefinition,
      systemPrompt,
      temperature,
      requireToolApproval: appliedToolApproval(
        "eval",
        resolvedExecution.requireToolApproval,
      ),
      respectToolVisibility: hostPolicy?.respectToolVisibility,
        runUnloadedToolCalls: resolvedExecution.runUnloadedToolCalls,
      modelVisibleMcpToolResults: hostPolicy?.modelVisibleMcpToolResults,
      toolCallTimeoutForServer,
      ...(resolvedExecution.harness
        ? { harness: resolvedExecution.harness }
        : {}),
      ...(descriptionOverridesFromMarker(toolDescriptionOverride)
        ? {
            toolDescriptionOverrides: descriptionOverridesFromMarker(
              toolDescriptionOverride,
            ),
          }
        : {}),
      // Host progressive-discovery toggle, same conversion as the chat-v2
      // routes and the session-sim runner. Only an explicit host value is
      // forwarded — absent stays undefined so prepareChatV2 keeps its
      // "auto" threshold behavior.
      ...(resolvedExecution.progressiveToolDiscovery !== undefined
        ? {
            progressiveToolDiscovery: {
              enabled: resolvedExecution.progressiveToolDiscovery,
            },
          }
        : {}),
      skills: turnSkills.skills,
      ...evalMcpResourceTools(test, suiteHostConfig),
      priorMessages: messageHistory,
      ...(builtInTools ? { builtInTools } : {}),
    });
    if (recorder?.journeySkillTarget) {
      journeySkills = journeySkillSession(recorder, iterationId, journeyPrompts(resolvedSteps).length, mcpClientManager, prepareTurn);
    }
    prepared = await withinStartup(harnessDeadlineAt, resolvedExecution.harness,
      selectedServers.map(id => readinessLabel(mcpClientManager, id, environment)),
      () => journeySkills ? journeySkills.prepare(0) : prepareTurn(recorder?.previewSkillTarget));
    // PR 4d review fix (Codex P2 / Cursor Medium): same persistence
    // prefix shape as the non-stream backend runner.
    backendEnhancedSystemPromptForPersist = prepared.enhancedSystemPrompt;
    skillsAtTurnForPersist = turnSkills.skillsAtTurn;
    if (toolDescriptionOverride) {
      stampDescriptionExperiment(
        iterationMetadataBase,
        toolDescriptionOverride,
        descriptionAppliedOnPreparedTools(
          prepared.allTools,
          toolDescriptionOverride,
        ),
      );
    }
    // Seed the case's attachments onto the box whenever anything in this
    // iteration can READ it — the emulated `bash` tool below, or a harness
    // running on the box with its own file tools. See
    // `evalBoxFilesystemIsReachable`; both gates read what ACTUALLY booted
    // rather than what the need asked for, for the same reason
    // `sandboxBinding` does.
    if (
      sandboxBinding &&
      // Attachments resolve through the RUN (`/evals/sandbox/attachments`); a
      // single-case run has none to resolve them through.
      runId &&
      evalBoxFilesystemIsReachable({
        runtimeKind: sandboxBinding.runtimeKind,
        harness: resolvedExecution.harness,
      })
    ) {
      // COMP-17: seed the case's pinned attachments before exposing `bash`
      // (parity with the local-BYOK path). Fail-honest — a throw here is caught
      // below and persisted as a failed iteration, never a silent run.
      attachmentsNote = await seedAndAnnotateEvalAttachments({
        bearer: bearerNow(convexAuthToken),
        runId: String(runId),
        // The EFFECTIVE id — see the identical note on the local path.
        testCaseId: test.testCaseId ?? testCaseId,
        sandboxId: sandboxBinding.sandboxId,
        promptTurns,
        // Name the tool this iteration's reader actually holds: the `bash`
        // injected just below on a terminal box, or the harness's own file
        // tools on a desktop one, which has no shell to offer.
        readWith:
          sandboxBinding.runtimeKind === "terminal"
            ? "the bash tool"
            : "your file tools",
        ...(abortSignal ? { signal: abortSignal } : {}),
      });
    }
    // `bash` is injected OUT-OF-BAND into the prepared tool map (the hosted
    // path serializes those to toolDefs for the backend agent, then executes
    // tool calls inspector-side), so it lands here rather than through the
    // registry — and only for a TERMINAL box, the only class that has a shell
    // to offer.
    if (sandboxBinding && sandboxBinding.runtimeKind === "terminal") {
      prepared.allTools[EVAL_BASH_TOOL_NAME] = buildEvalBashTool({
        sandboxId: sandboxBinding.sandboxId,
      });
    }
    // The first org resolve picks the runtime before tool discovery.
    // Only prompt steps offer prepared tools. Widget follow-ups are admitted at dispatch.
    const providerKey = extraBodyFields?.providerKey;
    if (
      endpointPath === "/stream/org" &&
      modelSelection?.source === "org" &&
      builtInTarget &&
      "projectId" in builtInTarget &&
      typeof providerKey === "string" &&
      !resolvedExecution.harness &&
      resolvedSteps.some((step) => step.kind === "prompt") &&
      Object.keys(prepared.allTools).length > 0
    ) {
      const modelWorkload = modelWorkloadFor({
        sourceType: "eval",
        tools: prepared.allTools,
      });
      const admitted = await resolveOrgProviderRuntimeForTarget(
        builtInTarget,
        providerKey,
        modelId,
        { bearerToken: bearerNow(convexAuthToken) },
        { modelSelection, modelWorkload },
      );
      if (
        admitted.runtimeLocation !== "cloud" ||
        admitted.providerKey !== providerKey
      ) {
        throw new ModelResolutionRefusalError([
          {
            code: "credential_missing",
            reason: "The connection changed. Select the model again.",
          },
        ]);
      }
    }
    // Inside the try: a renewal refused during setup reaches the catch, which
    // releases the box and records the setup failure. `runAssistantTurn`
    // sends `token` on each per-step Convex fetch, or reads
    // `turnAuthorization` on each step when the bearer renews.
    const turnAuthorization = bearerTurnAuthorization(convexAuthToken);
    evalAuthContext = {
      kind: "user_bearer",
      token: `Bearer ${bearerNow(convexAuthToken)}`,
      ...(turnAuthorization ? { turnAuthorization } : {}),
    };
    capture = previewSkillCapture(recorder, iterationId, prepared.previewSkillEvidence);
    // Last, so the agent's box (when it has one) holds what setup created.
    await runIterationSetupOrThrow(phases, evalBox?.binding.sandboxId, iterationMetadataBase);
  } catch (error) {
    // Release any sandbox provisioned before a later line in the try threw.
    await releaseEvalSandboxIfAny();
    await runIterationCleanupInto(phases, iterationMetadataBase);
    // The budget wrapper records cancellation. Never overwrite it with a setup failure.
    abortSignal?.throwIfAborted();
    if (isIterationBudgetAbort(error, abortSignal)) {
      throw abortSignal?.reason ?? error;
    }
    const refusal =
      error instanceof ModelResolutionRefusalError &&
      isOrgConfigurationRefusal(error)
        ? error
        : undefined;
    let errorMessage = error instanceof Error ? error.message : String(error);
    if (refusal?.code === "capability_unknown") {
      errorMessage += " Check Tools in the provider’s Capabilities or choose a model with verified tool support.";
    } else if (refusal?.code === "capability_missing") {
      errorMessage += " For this run, choose a model that supports tool calls.";
    }
    const incompleteToolListing = error instanceof ServerNotConnected;
    const setupCode = incompleteToolListing
      ? error.code
      : (refusal?.code ?? harnessFailureEvidenceOf(error)?.code);
    // A used-up trial is the plan's answer, not a fault: it stays out of Sentry.
    const trialRefused = setupCode === NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE;
    // A failure on the hop into the user's servers (`prepareChatV2` marks its
    // tool listing) fails every iteration of the run. That is theirs to fix and
    // must not page once per iteration; the row is written `setup_failed`
    // either way. The mark, not the catalog origin, decides: a refused
    // connection from our own control plane classifies as user_config too.
    if (refusal) {
      logger.warn("[evals] Model refused during setup", { code: refusal.code });
    } else if (trialRefused) {
      logger.info(
        "[evals] iteration setup refused: native harness trial used up",
        { code: setupCode },
      );
    } else if (isUserServerHopFault(error)) {
      logger.warn("[evals] iteration setup failed (prepareChatV2)", {
        slug: describeError(error).slug,
      });
    } else {
      logger.error("[evals] iteration setup failed (prepareChatV2)", error);
    }
    if (toolDescriptionOverride) {
      stampDescriptionExperiment(
        iterationMetadataBase,
        toolDescriptionOverride,
        false,
      );
    }
    // As on the hosted-turn path: a sandbox setup error keeps its code on
    // `evidence`, which the refusal reader does not look under, so a spend
    // limit's code joins it. Only a spend-limit code, never a retryable one.
    const setupStop = runStopRefusal(
      setupCode && isSpendLimitCode(setupCode)
        ? { code: setupCode, details: error }
        : error,
    );
    const setupCreditRecovery = setupStop?.recovery;
    if (setupCreditRecovery) {
      iterationMetadataBase.creditRecovery = setupCreditRecovery;
    }
    // The epoch-checked backend settlement already owns a refused native start.
    if (!startRefusal) await persistSetupFailedIteration({
      incompleteToolListing,
      ...(refusal ? { expectedRefusal: true } : {}),
      iterationId,
      runStartedAt,
      errorMessage,
      // The run view reads a refusal's code here, beside a sentence that
      // carries none (`notifyMCPJamLimitError`).
      ...(setupCode ? { errorDetails: JSON.stringify({ code: setupCode }) } : {}),
      iterationMetadataBase,
      // Same authored-case inputs the success path builds further down; this
      // runner is never reached by a model-free case.
      stageCase: buildStageAuthoredCase({
        test,
        ...(resolvedSteps.length ? { steps: resolvedSteps } : {}),
        turns: resolvedTest.promptTurns,
        caseNeedsModel: true,
      }),
      // Classify the error but never guess a culprit span: prepareChatV2's
      // getToolsForAiSdk rethrow does not identify the failing server.
      ...(setupSignals ? { setupSignals } : {}),
      ...(setupSpans?.length ? { setupSpans } : {}),
      ...(setupAudit ? { setupAudit } : {}),
      recorder,
      convexClient,
    });
    // Mirror the in-stream failure signal `streamIterationWithAiSdk` already
    // sends from its outer catch. Without this, the live test-runner UI
    // watching `streamTestCase` SSE finishes silently on hosted-model /
    // hosted-org-BYOK setup errors while the local-AI-SDK stream variant
    // emits an `error` event for the same failure mode. (Batch: no emit.)
    emit?.({
      type: "error",
      message: errorMessage,
    });
    // Suite summary aggregates `evaluation.passed`; a fresh
    // `evaluateMultiTurnResults([], ...)` returns `passed: true` for negative
    // tests and for positive tests with no expected tools, so setup failures
    // would silently count as suite passes if we returned that as-is.
    const failedEvaluation = evaluateMultiTurnResults(
      promptTurns,
      [],
      test.isNegativeTest,
      test.matchOptions,
    );
    failedEvaluation.passed = false;
    return {
      creditsExhausted: setupStop !== undefined,
      ...(setupCreditRecovery ? { creditRecovery: setupCreditRecovery } : {}),
      incompleteToolListing,
      ...(trialRefused ? { nativeHarnessTrialRefusal: errorMessage } : {}),
      evaluation: failedEvaluation,
      iterationId,
      ...(toolPolicyGate?.blocks.length
        ? { policyBlockCount: toolPolicyGate.blocks.length }
        : {}),
    };
  }
  // Maps account-routed calls back to the server's tools. A harness turn
  // builds its own MCP tools, from the same account groups by the same merge.
  const accountRouting = accountRoutingFromTools(prepared.allTools);

  // PR 5b: drive the per-turn loop through `runAssistantTurn` (the same
  // engine chat / playground / synthetic / non-stream eval already use).
  // Engine owns the Convex `/stream` per-step loop, tool execution,
  // trace persistence, abort plumbing, progressive discovery, and
  // approval handling. Eval owns the per-turn `runAssistantTurn` call,
  // SSE callback wiring (text deltas via `onLiveTextDelta`, tool
  // call/result/step events via the PR 5b-pre callbacks), failure
  // detection, persistence, and grading. The auth context is built at the
  // end of the setup try above.

  // Cursor review fix (mirrors PR 4b for the non-stream backend
  // runner): the engine swallows AbortError internally (sets its
  // `aborted` flag, omits `turnTrace`, doesn't throw out of
  // `runAssistantTurn`). Read `abortSignal.aborted` directly as the
  // authoritative cancellation signal, used at the top of each
  // iteration AND after every per-turn call (success or catch).
  const isAborted = () => abortSignal?.aborted === true;
  const returnCancelled = async () => {
    await runIterationCleanupInto(phases, iterationMetadataBase);
    await markIterationStopped({
      runBackend,
      iterationId,
      attemptId: iterationId
        ? recorder?.executionAttemptIdFor?.(iterationId)
        : undefined,
      abortSignal,
      toolCalls: toolsCalledByPrompt.flat(),
      uncertainWrites: iterationCalls.uncertainWrites(
        runLiveness?.confirmedAt(),
      ),
    });
    return {
      // Aborted mid-iteration — never score as passed (a pinned-only case would
      // otherwise short-circuit to passed:true). Same guard the local driver
      // applies in `returnLocalCancelled`: a stopped trial has not met its
      // assertions, it simply stopped being observed.
      evaluation: {
        ...evaluateMultiTurnResults(
          promptTurns,
          toolsCalledByPrompt,
          test.isNegativeTest,
          test.matchOptions,
        ),
        passed: false,
      },
      iterationId,
    };
  };

  let accumulatedUsage: UsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };

  let iterationError: string | undefined = undefined;
  let iterationErrorDetails: string | undefined = undefined;
  /** Which layer raised `iterationError`, when the executor classified it. */
  let iterationStepError:
    | { source?: "model" | "setup"; code?: string; httpStatus?: number }
    | undefined = undefined;
  const capturedSpans: EvalTraceSpan[] = [];
  const capturedSpanPromptIndices = new Map<EvalTraceSpan, number>();
  const requestPayloads: LiveChatTraceRequestPayloadEntry[] = [];
  /** Each harness turn's MCP route, by promptIndex; empty on emulated runs. */
  const harnessMcpByPromptIndex = new Map<number, HarnessMcpAtTurn>();
  /**
   * Wire results for the friction signals, keyed as the GRADED call array
   * keys its calls. Filled per turn by `drive-hosted-eval-turn`; empty when
   * capture never armed, in which case the deriver falls back to the
   * transcript and reports `resultsUnavailable` for the identifier half.
   */
  const evidenceResults = new Map<string, FrictionResultEntry>();
  /** Set when ANY turn's evidence read came back incomplete. */
  const evidenceHadHole = { value: false };
  // PR 4d review fix (Codex P2 / Cursor Medium): see hoist above the
  // `prepareChatV2` try.
  const extractHostedToolCalls = (messages: ModelMessage[]): ToolCall[] =>
    routeToolCalls(
      extractToolCallsExcludingPolicyBlocks(
        { messages },
        toolPolicyGate?.blockedToolCallIds() ?? new Set(),
      ),
      accountRouting,
    );
  // Per-turn streaming play-by-play for the executeSteps handlers (headless in batch).
  const hostedBuildSinks = emit
    ? buildHostedEvalSinks({
        emit,
        messageHistory,
        capturedSpans,
        accumulatedUsage,
        withSystemPrefix,
        extractToolCalls: extractHostedToolCalls,
        buildTraceSnapshotEvent,
      })
    : undefined;
  // §2 + fail-fast facts from the executeSteps path.
  let hostedStepSkippedSteps: unknown[] = [];
  let hostedStepResults: unknown[] = [];
  let hostedStepScriptedFailures: { toolName: string; reason: string }[] = [];
  // Pinned (`toolCall`) steps run model-free inspector-side; their tool
  // failures accumulate here for the verdict's `failOnToolError` gate (the
  // hosted analogue of `LocalEvalTurnAcc.pinnedToolErrors`).
  const pinnedToolErrors: ToolErrorRecord[] = [];
  // Hosted unify: drive the iteration through executeSteps; the handlers wrap
  // driveHostedEvalTurn (which mutates the acc), so the post-loop verdict +
  // finishParams below consume `acc` + the executor's StepExecutionState.
  // ANNOTATED, because `resolveSteps` returns `test.steps` verbatim when the
  // case carries them — so the note `seedAndAnnotateEvalAttachments` put on
  // `promptTurns` would never reach the model on a step-authored case.
  const steps = annotateStepsWithAttachments(
    withCaseArgumentMatching(resolvedSteps, test.matchOptions),
    attachmentsNote,
  );
  /**
   * What the run FROZE about tool-call evidence, as reported by the first
   * harness turn's proxy-token mint.
   *
   * Read from the mint rather than from a flag: the mint reports the decision
   * the control plane recorded at RUN CREATION, so a flag flipped mid-run
   * cannot change what this iteration does. Stays undefined on the emulated
   * path and on any run that never mints — which reads as capture off, the
   * same as a run from before evidence existed.
   */
  let harnessEvidenceDecision:
    | {
        captureEnabled: boolean;
        gradingSource: "narration" | "evidence";
        turnId: string;
      }
    | undefined;
  // Eval attribution on every `/stream` and `/stream/org` call this iteration
  // makes: the backend resolves a call that names an eval iteration or run for
  // the `evalTarget` purpose (no implicit OpenRouter fallback), attaches its
  // execution record to that iteration row, and stamps both ids on the usage
  // record. Both are real Convex ids (`testIteration`, `testSuiteRun`); the
  // usage writer validates them as such, so nothing else may ride here. A
  // quick run has an iteration but no suite run (`runId === null`), so it
  // sends the iteration alone.
  const evalAttributedBodyFields: Record<string, unknown> | undefined =
    iterationId || runId
      ? {
          ...(extraBodyFields ?? {}),
          ...(iterationId ? { evalIterationId: String(iterationId) } : {}),
          ...(runId ? { evalRunId: String(runId) } : {}),
        }
      : extraBodyFields;
  // Claude web and ChatGPT web: steps run on the vendor's App, on each prompt's still-open page.
  const webTurnSteps = webTurnStepsFor(resolvedExecution.harness, steps, abortSignal);
  // and each turn records the vendor's window, joined into the iteration's video.
  const webTurnVideos = isWebClientRuntimeId(resolvedExecution.harness) ? createWebTurnVideos() : undefined;
  const benchmark = !isModelFreeCase(test) && (recorder?.benchmarkJourney || recorder?.experiment?.pair);
  if (benchmark && (!iterationId || steps.some((step) => step.kind !== "prompt")))
    throw new Error("Choose a hosted Journey with a scripted prompt prefix.");
  const prefix = benchmark ? journeyPrompts(steps) : [];
  const hostedHandlers = buildHostedStepHandlers({
    ...(benchmark && recorder && iterationId && { benchmarkIteration: {
      recorder, benchmark: recorder.benchmarkJourney, runId: String(recorder.runId), iterationId: String(iterationId),
      skills: journeySkills,
      prompts: prefix,
    } }),
    ...evalToolTraceContextOption(suiteHostConfig, iterationId),
    ...(webTurnSteps ? { webTurnSteps } : {}),
    ...(webTurnVideos ? { webTurnVideos } : {}),
    // See the local path: one turn's slice of the run's frozen budget.
    turnTimeoutMs: budgets.turnTimeoutMs,
    toolCallTimeoutForServer,
    iterationDeadlineAt: sandboxWait ? Date.now() + sandboxWait.clock.remainingMs() : iterationDeadlineAt,
    browser,
    prepared,
    modelDefinition,
    modelId,
    selectedServers,
    mcpClientManager,
    evalAuthContext,
    endpointPath,
    extraBodyFields: evalAttributedBodyFields,
    ...(modelSelection ? { modelSelection } : {}),
    ...(extraHeaders ? { extraHeaders } : {}),
    toolChoice,
    toolPolicyGate,
    abortSignal,
    maxSteps: MAX_STEPS,
    runStartedAt,
    isAborted,
    agentLoop: resolvedExecution.agentLoop,
    harness: resolvedExecution.harness,
    requireToolApproval: resolvedExecution.requireToolApproval,
    // ── Harness execution (harness hosts only; every field below is inert on
    // the emulated path, which is why they are all conditional).
    //
    // THE SAME BOX the tool resolver already exposes as `bash`, handed to the
    // harness as well; a paired desktop holds Browser alone. It rides the
    // handler options rather than the host config because the run's config
    // snapshot is member-readable, so a binding writable there would be
    // forgeable.
    //
    // The whole binding, `workdir` included: dropping it rooted every eval
    // harness Shell at whatever the turn fell back to instead of the box's.
    ...(resolvedExecution.harness && evalBox
      ? { harnessSandboxBinding: evalBox.binding }
      : {}),
    // How the sandbox reaches this inspector's MCP proxy. An eval run builds
    // an ephemeral authorized manager exactly as the hosted chat routes do, so
    // it resolves the SAME strategy rather than re-deriving the plane — and
    // `runHarnessTurn` throws without one whenever servers are selected, which
    // for an eval suite is always.
    ...(harnessMcpProxy ? { harnessMcpProxy } : {}),
    harnessServerNames: Object.fromEntries(selectedServers.map(id => [id, readinessLabel(mcpClientManager, id, environment)])),
    harnessDeadlineAt,
    ...(harnessExecutionTarget ? { harnessExecutionTarget } : {}),
    // The iteration this run's harness turns record evidence against. Sent
    // only on the harness path with a real iteration row: a quick run has no
    // run to attach evidence to, and the emulated engine records firsthand
    // results already. Whether anything is actually recorded is decided
    // downstream by the run's FROZEN capture decision, which the mint reports.
    ...(resolvedExecution.harness && iterationId
      ? {
          evalIterationId: String(iterationId),
          evalExecutionAttemptId: nativeAttemptId,
          ...(runId ? { evalRunId: String(runId) } : {}),
          evalHostConfigId: nativeHostConfigId,
          onHarnessEvidenceDecision: (decision) => {
            harnessEvidenceDecision = decision;
          },
        }
      : {}),
    ...(webClientRun ? { webClientRun } : {}),
    // The sealed policy + the sink that accounts its refusals. Blocks land on
    // the SAME gate the in-process path records into, so `policyBlocks` and the
    // matcher exclusion below cover both origins with no second code path.
    ...(harnessToolPolicy
      ? {
          harnessToolPolicy,
          onHarnessPolicyBlocks: (blocks) => {
            for (const block of blocks) {
              toolPolicyGate?.recordBlock({
                toolName: block.toolName,
                reason: block.reason,
                classification: block.classification,
                ...(block.toolCallId ? { toolCallId: block.toolCallId } : {}),
              });
            }
          },
        }
      : {}),
    // The iteration's skill plan, which a harness turn carries out: a frozen
    // run's skills on its box, `[]` for the without-skills arm, and an
    // unpinned turn's box left as it is. MCPJam's agent builds its tools from
    // the same plan.
    ...(turnSkills.skills.runtime.kind === "harness"
      ? { skillPlan: turnSkills.skills }
      : {}),
    // Each harness turn's skills event, from what its box writer wrote.
    ...(turnSkills.skills.runtime.kind === "harness"
      ? {
          onBoxSkillsWritten: (written) =>
            reportBoxSkillsDelivered("eval", turnSkills.skills, written),
        }
      : {}),
    // Passed EXPLICITLY: `runHarnessTurn` reads built-ins off this field and
    // nowhere else, so supplying only `tools` would hand the runtime a turn
    // with no built-ins and no way to notice.
    ...(builtInTools ? { builtInTools } : {}),
    // The host's MCP tool-CONSTRUCTION policies, for the same reason and with
    // the same hazard as `builtInTools` above.
    //
    // The `prepareChatV2` call a few dozen lines up builds THIS iteration's
    // emulated tool set from `hostPolicy`. A harness turn never consumes that
    // set — `runHarnessTurn` rebuilds the model-facing MCP tools itself — and
    // reads each policy off these fields and nowhere else, so a policy that
    // stops here does not exist at all on host-executed delivery.
    // `driveHostedEvalTurn` gates all three behind `harness`, so an emulated
    // iteration is unaffected by any of this.
    //
    // `tasks` is the run-level seam (`resolveToolTaskSeam`, resolved once in
    // `runEvalSuiteWithAiSdk` and threaded down) rather than anything derived
    // here — same object `getEvalToolsForAiSdkOrThrow` built the run's tool set
    // with. Note the per-iteration `prepareChatV2` above does NOT take it; that
    // is a pre-existing emulated-path gap, deliberately left alone here because
    // closing it would change emulated eval behaviour.
    //
    // Definedness, not truthiness: `respectToolVisibility: false` IS the
    // SEP-1865 opt-out.
    ...(hostPolicy?.modelVisibleMcpToolResults !== undefined
      ? { modelVisibleMcpToolResults: hostPolicy.modelVisibleMcpToolResults }
      : {}),
    ...(hostPolicy?.respectToolVisibility !== undefined
      ? { respectToolVisibility: hostPolicy.respectToolVisibility }
      : {}),
    ...(tasks !== undefined ? { tasks } : {}),
    ...(builtInTarget && "projectId" in builtInTarget
      ? { projectId: builtInTarget.projectId }
      : {}),
    // The run's PROJECT ENVIRONMENT — the grant boundary the harness path
    // scopes its BROKERED external-account credential check to. Harness-gated
    // like the rest of this cluster; the emulated path resolves no such
    // credential and would only carry an unused field.
    ...(resolvedExecution.harness && projectEnvironmentId
      ? { environmentId: projectEnvironmentId }
      : {}),
    // Replay only: the run HAS an environment and this process cannot name it.
    // Keeps the refusal honest instead of blaming a selection.
    ...(resolvedExecution.harness &&
    !projectEnvironmentId &&
    projectEnvironmentUnresolvedReason
      ? { environmentUnresolvedReason: projectEnvironmentUnresolvedReason }
      : {}),
    logSuffix: emit ? " (stream)" : "",
    extractToolCalls: extractHostedToolCalls,
    // The evidence reconciler's exclusion set, read fresh per turn — a
    // policy-refused call never reached a server, so its absence from the
    // wire record must not degrade the turn to narration grading.
    policyBlockedToolCallIds: () =>
      toolPolicyGate?.blockedToolCallIds() ?? new Set(),
    acc: {
      messageHistory,
      traceMessageHistory,
      capturedSpans,
      traceMessagePromptIndices,
      capturedSpanPromptIndices,
      requestPayloads,
      harnessMcpByPromptIndex,
      evidenceResults,
      evidenceHadHole,
      accumulatedUsage,
      toolsCalledByPrompt,
      iterationCalls,
    },
    buildSinks: hostedBuildSinks,
    resolvePinnedServerKey: (pinned) =>
      resolvePinnedServerKey(pinned, environment, selectedServers, mcpClientManager, recorder),
    pinnedToolErrors,
    ...(emit
      ? {
          emitPinnedTurn: (payload: PinnedTurnSsePayload) =>
            emitPinnedTurnSse(
              {
                emit,
                withSystemPrefix,
                extractToolCalls: extractHostedToolCalls,
                buildTraceSnapshotEvent,
              },
              payload,
            ),
        }
      : {}),
  });
  const toolDeclarations = collectToolDeclarations(mcpClientManager, selectedServers);
  const stepState = createStepExecutionState({
    ...toolDeclarations,
    accountRouting,
    getToolInventory: () =>
      toTranscriptToolInventory(
        narrowToolsToAdvertised(
          prepared.allTools,
          prepared.progressivePlan,
          prepared.discoveryState,
        ),
        collectToolAnnotations(mcpClientManager, selectedServers),
        toolDeclarations,
      ),
  });
  let result: Awaited<ReturnType<typeof executeSteps>>;
  let evidenceFailed = false;
  try {
    result = await executeStepsWithClientControls({
      setupFailure: capture?.setupFailure,
      // The bounded driver consumes the entire prefix and continuation once.
      steps: benchmark
        ? [steps[0] ?? { id: "simulation", kind: "prompt", prompt: "" }]
        : steps,
      state: stepState,
      browser: webTurnSteps ? webTurnSteps.route(browser) : browser,
      handlers: capture?.observe(hostedHandlers) ?? hostedHandlers,
      // Read the way the readiness sign-in reads them: by name, before the steps.
      projectSecrets: projectSecretsFor({
        bearer: () => bearerNow(convexAuthToken),
        ...(builtInTarget && "projectId" in builtInTarget ? { projectId: builtInTarget.projectId } : {}),
        ...(projectEnvironmentId ? { environmentId: projectEnvironmentId } : {}),
      }),
      inputAnswers: caseInputAnswers(test, mcpClientManager),
      onClientDecision: (span) => {
        capturedSpans.push(span);
        if (typeof span.promptIndex === "number")
          capturedSpanPromptIndices.set(span, span.promptIndex);
      },
      resolveDeniedToolServer: (step) =>
        resolvePinnedServerKey(step, environment, selectedServers, mcpClientManager, recorder),
      isAborted,
      ...(emit
        ? {
            onStepStatus: (e) =>
              emit({
                type: "step_status",
                turnIndex: e.turnOrdinal,
                stepId: e.stepId,
                kind: e.kind,
                status: e.status,
              }),
          }
        : {}),
    }, browser, {
      bearer: bearerNow(convexAuthToken),
      eligible: !harnessOfHostConfig(workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride)),
      hasSavedAnswers: Boolean(test.inputAnswers?.length),
      toolApprovals: test.toolApprovals,
      requireToolApproval: (test.hostConfigOverride?.requireToolApproval ?? suiteHostConfig?.requireToolApproval) === true,
      host: workspacePresentationHostConfig(suiteHostConfig, test.hostConfigOverride),
      servers: selectedServers.map((id) => ({ id, name: getServerLabelForEvalError(id, environment) })),
      signal: abortSignal,
    });
    if (!resolvedExecution.harness) {
      await recordClimbToolObservation(
        recorder, iterationId, mcpClientManager, toolDeclarations, selectedServers, modelId,
      );
    }
    try {
      await capture?.persist();
    } catch (error) {
      // A partial write must not replay prompts or bypass cleanup. Keep the
      // original step outcome so cancellation and the budget still take priority.
      logger.warn("[evals] Failed to record live skill evidence", {
        iterationId,
        slug: describeError(error).slug,
      });
      evidenceFailed = true;
      result.iterationError ??= "Could not record live skill evidence. Check the round before retrying.";
    }
  } finally {
    // EFTW-90: the declared files come off the agent's box before it goes.
    gradingFiles = await collectDeclaredGradingFiles(phases, evalBox?.binding.sandboxId);
    await webTurnSteps?.release();
    // The eval sandbox is only used during the agent run; release as soon as it
    // finishes or throws — the verdict/finalize below don't need it, and the
    // backend GC reaps anything this misses.
    await releaseEvalSandboxIfAny();
  }
  // Same discrimination as the local runner's catch: the engine swallows
  // AbortError and returns normally, so a blown ITERATION budget reaches here
  // looking exactly like a cancel. Throwing hands it back to
  // `runIterationUnderBudget`, which marks the iteration timed out.
  if (isIterationBudgetAbort(undefined, abortSignal)) {
    await runIterationCleanupInto(phases, iterationMetadataBase);
    throw abortSignal?.reason;
  }
  // Cancel reaches this worker only at its next read of the run, and the row
  // ignores a finished write once it is cancelled. Read it now so a write the
  // user cancelled is recorded on the stopped row rather than dropped.
  if (!result.cancelled && !isAborted() && iterationCalls.dispatchedWrite()) {
    await runLiveness?.check().catch((error: unknown) => {
      // The run is aborted with this stop; `isAborted` below acts on it.
      if (!isEvalRunStoppedError(error)) throw error;
    });
  }
  // The executor's own report first — see the local runner for why.
  if (result.cancelled || isAborted()) return await returnCancelled();
  if (result.timeout) iterationMetadataBase.timeout = result.timeout;
  if (result.iterationError) {
    iterationError = result.iterationError;
    iterationErrorDetails = result.iterationErrorDetails;
    if (result.errorSource) {
      iterationStepError = {
        source: result.errorSource,
        ...(result.errorCode ? { code: result.errorCode } : {}),
        ...(typeof result.errorHttpStatus === "number"
          ? { httpStatus: result.errorHttpStatus }
          : {}),
      };
    }
  }
  const incompleteToolListing = result.errorSource === "setup" && result.errorCode === "server_not_connected";
  const pinnedSetupFailure = result.setupFailure || incompleteToolListing;
  // Did OUR infrastructure fail the turn? Structured evidence only; a setup
  // failure of the server under test is never re-labelled as infra.
  const infraError = pinnedSetupFailure
    ? undefined
    : resolveIterationInfraError(
        result,
        // `/stream` runs on MCPJam's own keys; `/stream/org` on the org's
        // connection, ours to exclude only for a first-party hosted provider.
        endpointPath === "/stream/org"
          ? byokEndpointOwnership(
              typeof extraBodyFields?.providerKey === "string"
                ? extraBodyFields.providerKey
                : undefined,
            )
          : "platform",
      );
  hostedStepSkippedSteps = stepState.skippedSteps;
  hostedStepResults = buildStepResultRecords(stepState, steps);
  hostedStepScriptedFailures = buildStepScriptedCheckFailures(stepState);

  // Fold widget→host tool calls into each turn's actual-call set once (see the
  // local path) so a single "tool was called" check covers widget-initiated
  // calls whether authored as an expected tool call or a predicate.
  const toolsCalledByPromptWithWidgets = mergeToolCallsByPromptIndex(
    mergeViewToolEvidence(toolsCalledByPrompt, browser.viewToolCalls ?? []),
    widgetToolCallsByPromptIndex(browser.browserInteractionSteps),
  );
  const failOnToolError = failsOnToolError(
    advancedConfig,
    test.acceptancePolicy,
  );
  // Which transcript the predicate gate reads. EVIDENCE grading gets the
  // trace transcript (raw results and reconstructed wire-only calls are what
  // evidence-aware predicates are for); narration grading keeps the model
  // transcript even when capture enriched the persisted view, so a
  // capture-on/narration-graded run's verdict is unchanged by enrichment.
  const gateMessages =
    harnessEvidenceDecision?.gradingSource === "evidence"
      ? traceMessageHistory
      : messageHistory;
  const traceForGate =
    capturedSpans.length > 0 || gateMessages.length > 0
      ? {
          ...(capturedSpans.length > 0 ? { spans: capturedSpans } : {}),
          messages: gateMessages as ModelMessage[] as Array<{
            role: string;
            content: unknown;
          }>,
        }
      : undefined;
  // Per-turn predicate results from step assert execution (hosted parity).
  const turnCheckResults = resolveTurnCheckResultsFromStepExecution(
    stepState,
    steps,
  );
  const effectivePredicates = test.successPredicates?.length
    ? test.successPredicates
    : isPinnedOnly({ caseType: test.caseType, promptTurns, steps: test.steps })
      ? ([{ type: "widgetRendered" }] as NonNullable<
          typeof test.successPredicates
        >)
      : undefined;
  // Flush before the shared verdict reads scripted-check failures (see local path).
  browser.flushActiveWidgetChecks();
  const stepToolAnnotations = collectToolAnnotations(
    mcpClientManager,
    selectedServers,
  );
  const { evaluation, passed, predicateResults, platformGates } = buildEvalIterationVerdict({
    ...toolDeclarations,
    accountRouting,
    pinnedCalls: stepState.pinnedCalls,
    clientDecisions: stepState.clientDecisionLog?.decisions,
    promptTurns: benchmark
      ? journeyVerdictTurns(promptTurns, prefix.length, traceMessagePromptIndices)
      : promptTurns,
    toolsCalledByPrompt: toolsCalledByPromptWithWidgets,
    isNegativeTest: test.isNegativeTest,
    matchOptions: test.matchOptions,
    // Skill-tool calls are exempt from tool-call expectations (see local path).
    skillToolsActive: hasSkillTools(Object.keys(prepared.allTools)),
    mcpResourceToolNames: builtInMcpResourceToolNames(prepared.allTools),
    // See the local path: the declaration a schema/annotation check reads,
    // narrowed to what progressive discovery advertised. `prepared` is always
    // assigned on this runner, so the plan and state are read directly rather
    // than through a captured copy.
    selectionTools: narrowToolsToAdvertised(
      prepared.allTools,
      prepared.progressivePlan,
      prepared.discoveryState,
    ),
    // See the sibling call site: `annotations` are not on the ToolSet.
    ...(stepToolAnnotations
      ? { selectionToolAnnotations: stepToolAnnotations }
      : {}),
    turnCheckResults,
    effectivePredicates,
    trace: traceForGate,
    usage: hasReportedUsage(accumulatedUsage) ? accumulatedUsage : undefined,
    renderObservations: summarizeRenderObservations(
      browser.widgetRenderObservations,
    ),
    toolErrors: pinnedToolErrors,
    iterationError,
    failOnToolError,
    pinnedToolErrors,
    // §2: legacy push-model failures + executeSteps interact/widget-assert failures.
    scriptedCheckFailures: [
      ...browser.scriptedCheckFailures,
      ...hostedStepScriptedFailures,
    ],
    // Guards against vacuous passes. @see assessAgentActivity
    agentActivity: assessAgentActivity({
      modelFree: isModelFreeCase(test),
      isNegativeTest: test.isNegativeTest === true,
      // Resolved: steps-authored cases leave the top-level list undefined.
      expectedToolCalls: resolveEvalTestCase(test).expectedToolCalls.length,
      toolSurface: {
        mcpTools: Object.keys(prepared?.allTools ?? {}).length,
        browserTools:
          parseBrowserToolPolicy(resolvedExecution.browserToolPolicy, {
            source: "agent-activity",
            quiet: true,
          }) !== undefined,
      },
      toolCalls: toolsCalledByPromptWithWidgets.flat().length,
      modelInvocations: countModelInvocations({
        spans: traceForGate?.spans,
        messages: traceForGate?.messages,
      }),
    }),
  });
  const promptTraceSummaries = buildPromptTraceSummaries(
    evaluation,
    turnCheckResults,
  );
  const widgetSnapshots = await captureMcpAppWidgetSnapshots({
    injectOpenAiCompat,
    messages: messageHistory,
    mcpClientManager,
    uploadTarget: evalSnapshotUploadTarget(bearerForCleanup(convexAuthToken), iterationId),
  });
  // An external-account turn spends no MCPJam credits, so its errors (the
  // vendor's own words) never stop the run as if MCPJam's had run out. The
  // engine's spend-limit code goes in too: a harness broker's spend-cap
  // sentence names no code, so without it a terminal cap let the remaining
  // trials run. A native harness setup error carries its code only on the
  // typed evidence (`infra.code`). Only a spend-limit code: a gateway
  // throttle's `mcpjam_rate_limit` is retryable and must not skip the rest.
  const spendLimitCode = [result.errorCode, result.errorInfra?.code].find(
    (code): code is string => code !== undefined && isSpendLimitCode(code),
  );
  const creditRefusal = {
    message: iterationError,
    details: iterationErrorDetails,
    ...(spendLimitCode ? { code: spendLimitCode } : {}),
  };
  const stopRefusal =
    modelSource !== "external-account"
      ? runStopRefusal(creditRefusal)
      : undefined;
  const creditsExhausted = stopRefusal !== undefined;
  // On the row, where the v1 projection reads it back as `infraError.recovery`.
  const creditRecovery = stopRefusal?.recovery;
  if (creditRecovery) iterationMetadataBase.creditRecovery = creditRecovery;
  // PR (this change): the resolved system prompt now flows through
  // `appendEvalTurnTrace.systemPrompt`. The `withSystemPrefix` closure
  // above still applies the prefix to LIVE SSE `trace_snapshot` events
  // for the test-runner UI (different consumer than the stored
  // transcript).
  const codeGrading = await finishIterationPhases(
    phases,
    {
      ...(pinnedSetupFailure || infraError || evidenceFailed
        ? { notRun: "Not run: the iteration didn't finish." }
        : {}),
      ...(gradingFiles ? { files: gradingFiles } : {}),
      input: () =>
        buildGradingInput({
          scenario: { title: test.title, isNegativeTest: test.isNegativeTest },
          messages: (harnessEvidenceDecision?.captureEnabled ? traceMessageHistory : messageHistory) as Array<{ role: string; content: unknown }>,
          toolCalls: evaluation.toolsCalled,
          usage: hasReportedUsage(accumulatedUsage) ? accumulatedUsage : undefined,
          ...(expectedOutput ? { expectedOutput } : {}),
          expectedToolCalls,
        }),
    },
    iterationMetadataBase,
  ) ?? test.codeGradingNotRun;
  const finishParams = buildIterationFinishParams({
    iterationId,
    platformGates,
    ...(codeGrading ? { codeGrading } : {}),
    ...(runId !== null ? { runId: String(runId) } : {}),
    ...(gradingMode ? { gradingMode } : {}),
    scoreMatchOptions: scoreMatchOptionsFor(test.matchOptions, promptTurns),
    ...(test.isNegativeTest ? { isNegativeTest: true } : {}),
    passed: passed && !evidenceFailed,
    evaluation,
    usage: accumulatedUsage,
    // Keep executed pinned results in the persisted trace even when the
    // model-visible transcript applies a narrower result projection.
    messages: traceMessageHistory,
    traceMessagePromptIndices,
    // The RESOLVED id, not `test.model`: `modelId` is what `executeTestCase`
    // canonicalized and what the hosted `/stream` call actually billed, so
    // attribution here agrees with the provider request. (This runner is never
    // reached by a model-free case — those dispatch to the local runner.)
    modelId,
    ...(modelSource ? { modelSource } : {}),
    ...(backendEnhancedSystemPromptForPersist
      ? { systemPrompt: backendEnhancedSystemPromptForPersist }
      : {}),
    ...(skillsAtTurnForPersist ? { skillsAtTurn: skillsAtTurnForPersist } : {}),
    spans: capturedSpans,
    capturedSpanPromptIndices,
    requestPayloads,
    nativeHarness: Boolean(resolvedExecution.harness),
    harnessMcpByPromptIndex,
    prompts: promptTraceSummaries,
    // Where the friction signals read their tool results from. THREE TIERS,
    // and the middle one is the reason this is threaded at all:
    //
    //   capture on + complete  → the wire record, with per-call timing, which
    //                            is the only thing that can establish
    //                            availability on a harness run;
    //   capture on + a hole    → notMeasured, because a partial record would
    //                            answer "nobody used this identifier" from
    //                            calls we know are missing;
    //   capture off            → nothing, so the deriver falls back to the
    //                            transcript: retries stay measured and the
    //                            identifier half honestly says it did not look.
    ...(harnessEvidenceDecision?.captureEnabled
      ? {
          frictionEvidence: evidenceHadHole.value
            ? ({
                kind: "notMeasured",
                reason: "evidenceIncomplete",
              } as const)
            : ({
                kind: "harnessEvidence",
                resultsByToolCallId: evidenceResults,
              } as const),
        }
      : {}),
    // UVH-IN2: the layer that raised the fatal error, so the chain can say a
    // provider outage was ours rather than filing it against the server.
    ...(iterationStepError ? { stepError: iterationStepError } : {}),
    ...(widgetSnapshots ? { widgetSnapshots } : {}),
    // Browser-rendered MCP App eval (PR 14): hosted-path browser artifacts
    // (see the non-stream backend runner).
    widgetRenderObservations: browser.widgetRenderObservations,
    browserInteractionSteps: browser.browserInteractionSteps,
    // A model-free pinned setup failure (server not connected) records as
    // `setup_failed` — it never reached the question; an infra failure as
    // `failed` + `infraError`; everything else completes (a failed verdict is
    // still a completed run). Mirrors the local runner.
    status: pinnedSetupFailure
      ? "setup_failed"
      : infraError || evidenceFailed
        ? "failed"
        : "completed",
    recording: recordingOutcome({
      log: stepState.clientDecisionLog,
      interactionFailures: stepState.interactionFailures,
      browserInteractionSteps: browser.browserInteractionSteps,
    }),
    ...(infraError ? { infraError } : {}),
    startedAt: runStartedAt,
    ...(iterationError ? { error: iterationError } : {}),
    ...(iterationErrorDetails ? { errorDetails: iterationErrorDetails } : {}),
    predicateResults,
    ...(toolPolicyGate?.blocks.length
      ? { policyBlocks: toolPolicyGate.blocks }
      : {}),
    ...(toolPolicyGate?.warnings.length
      ? { policyWarnings: toolPolicyGate.warnings }
      : {}),
    ...(toolPolicyGate ? { toolPolicy: toolPolicyGate.policy } : {}),
    ...(hostedStepSkippedSteps.length
      ? { skippedSteps: hostedStepSkippedSteps }
      : {}),
    ...(hostedStepResults.length ? { stepResults: hostedStepResults } : {}),
    // This runner is never reached by a model-free case (those dispatch to the
    // local runner), so the case always has a model turn that could select.
    stageCase: buildStageAuthoredCase({
      test,
      ...(resolvedSteps.length ? { steps: resolvedSteps } : {}),
      turns: resolvedTest.promptTurns,
      caseNeedsModel: true,
    }),
    stageToolErrors: pinnedToolErrors,
    iterationMetadataBase,
    ...(hostPolicy ? { hostPolicy } : {}),
    ...(toolSignals ? { toolSignals } : {}),
    ...(setupSignals ? { setupSignals } : {}),
    ...(setupSpans?.length ? { setupSpans } : {}),
    ...(setupAudit ? { setupAudit } : {}),
    injectOpenAiCompat,
    // D7: same `prepared.allTools` source the local runner threads through —
    // this runner always has a model turn (see the `stageCase` comment
    // above), so `prepared` is always assigned by this point. Narrowed to
    // what progressive discovery actually advertised, when enabled — see
    // `narrowToolsToAdvertised`.
    selectionTools: narrowToolsToAdvertised(
      prepared.allTools,
      prepared.progressivePlan,
      prepared.discoveryState,
    ),
  });
  // RE-READ THE DERIVED VERDICT so run totals agree with the persisted row.
  //
  // At `enforce` the iteration's result is the conjunction of the boolean
  // pipeline and the gating score rows, computed inside
  // `buildIterationFinishParams`. `evaluation.passed` still holds the
  // matcher's answer, and THAT is what `runEvalSuiteWithAiSdk` aggregates into
  // `summary.passed`/`failed`/`passRate` and what `passCriteria` is judged
  // against — so a strictness catch would persist `failed` on the iteration
  // while the run counted it a pass, and the pass rate would be inflated by
  // exactly the cases `enforce` exists to catch. Those catches are EXPECTED
  // during the soak, so this drift is reachable, not theoretical.
  //
  // Assigned AFTER the call, never before: the score rows derive the
  // `toolCalls:match` row from `evaluation.passed`, which must remain the
  // MATCHER's answer at derivation time.
  evaluation.passed = finishParams.passed;

  const incompleteSkillListing = !!capture?.setupFailure;
  await finalizeIterationWithBrowserArtifacts({
    browser,
    recorder,
    convexClient,
    convexAuthToken,
    finishParams: { ...finishParams, incompleteSkillListing, incompleteToolListing },
    // Collected by `releaseEvalSandboxIfAny` before the box went away — the
    // file only ever existed there, so it had to come off ahead of the
    // release, several hundred lines above this line.
    hostedRecording,
    vendorVideo: await webTurnVideos?.take(browser.secrets),
  });

  return {
    incompleteSkillListing,
    incompleteToolListing,
    creditsExhausted,
    ...(creditRecovery ? { creditRecovery } : {}),
    evaluation,
    iterationId: iterationId ?? undefined,
    ...(toolPolicyGate?.blocks.length
      ? { policyBlockCount: toolPolicyGate.blocks.length }
      : {}),
    ...(infraError ? { infraError } : {}),
    ...(finishParams.status === "left_recording" ? { leftRecording: true as const } : {}),
  };
};

// Thin streaming wrapper (`emit` required) — preserves the SSE call site in
// `streamEvalTestCaseWithManager` and the streaming tests.
export const streamTestCase = async (
  params: Omit<Parameters<typeof executeTestCase>[0], "emit" | "runBackend"> & {
    emit: StreamEmit;
    /** Absent: the Convex functions `convexClient` reaches. */
    runBackend?: EvalRunBackend;
  },
) => {
  const target = params.orgModelConfigTarget;
  const harnessRuntimeVenue = params.harnessRuntimeVenue ??
    (await shouldUseLocalHarness(harnessOfHostConfig(params.suiteHostConfig), bearerNow(params.convexAuthToken),
      target && "projectId" in target ? target.projectId : undefined,
      { scope: "unattended" }) ? "local" : "hosted");
  const pinned = {
    ...params,
    runBackend: params.runBackend ?? convexRunBackend(params.convexClient),
    harnessRuntimeVenue,
  };
  return harnessRuntimeVenue === "local"
    ? withLocalHarnessSlot(() => executeCommittedTestCase(pinned), params.abortSignal)
    : executeCommittedTestCase(pinned);
};
