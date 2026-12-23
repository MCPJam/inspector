import { useCallback, useMemo, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT } from "@mcpjam/sdk/contract";
import {
  isAwaitingFirstRunAfterTour,
  takeFirstRunAfterTour,
} from "@/components/evaluate/tour/tour-attribution";
import { toast } from "@/lib/toast";
import { clearEvalRunError, reportEvalRunError } from "./EvalRunErrorBanner";
import { formatUserError } from "@/lib/user-error";
import { convexErrMessage } from "@/lib/convex-error";
import {
  EvalServerConnectionError,
  withLaunchReason,
} from "@/lib/eval-launch-reason";
import { aiLaunchRefusalSentence } from "@/lib/ai-launch-problems";
import { track } from "@/lib/analytics";
import { isMCPJamProvidedModel } from "@/shared/types";
import { buildEvaluatePath, navigateApp, useAppNavigate } from "@/lib/app-navigation";
import type { EvalRoute, SuiteOverviewView } from "@/lib/eval-route-types";
import type {
  EvalCase,
  EvalSuite,
  EvalSuiteOverviewEntry,
  EvalSuiteRun,
} from "./types";
import { getSuiteReplayEligibility } from "./replay-eligibility";
import {
  buildSuiteRunPlans,
  getEffectiveSuiteServers,
  getEnvironmentConflictMessage,
  getSelectedSuiteHostRunPlan,
} from "./helpers";
import {
  cancelEvalRun,
  isCancelEvalRunError,
} from "@/lib/apis/eval-cancel-api";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useEnvironmentLabelContext } from "@/components/project-environments/use-environment-label-context";
import { disambiguateLabels, environmentLabel } from "@/lib/environment-label";
import { draftTestCaseId } from "./draft-test-case";
import { isModelFree } from "@/shared/steps";
import { caseStepsForRun } from "@/lib/evals/case-run-steps";
import type { useEvalMutations } from "./use-eval-mutations";
import { authFetch } from "@/lib/session-token";
import {
  getBillingErrorMessage,
  getEvalIterationLimitFromError,
} from "@/lib/billing-entitlements";
import { usePlanLimitDialogStore } from "@/stores/plan-limit-dialog-store";
import { trackCaseLaunchTarget } from "../evaluate/case-workspace/pending-case-launches";
import type { ModelDefinition } from "@/shared/types";
import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";
import { summarizeQuickRunExecution } from "./quick-run-summary";
import {
  buildEvalConvexAuthPayload,
  getEvalApiEndpoints,
  rethrowIfBillingError,
  runEvals,
  runPinnedJourney,
  runEvalTestCase,
  type GenerationOptions,
} from "@/lib/apis/evals-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import { serverIdsForRefs, type SharedEvalAccountSelection } from "@/lib/evals/eval-accounts";
import { normalizeHostedServerNames } from "@/lib/apis/web/context";
import { generateAndPersistEvalTests } from "@/lib/evals/generate-and-persist-tests";
import { useConvexAccessToken } from "@/hooks/use-convex-access-token";
import type { JourneyCapability, JourneyRunSelection } from "@/lib/evals/journey-run-selection";
import {
  getDefaultTestCaseModelValue,
  getRunnableCaseModels,
  prepareEnvironmentTestCaseRun,
  prepareSingleTestCaseRun,
} from "./single-test-case-runner";
import {
  ensureLocalEnvironmentServers,
  planEnvironmentSuiteCaseRun,
  resolveQuickRunEnvironments,
} from "./environment-quick-run";
import type { EnsureServersReadyResult } from "@/hooks/use-app-state";

const findJourneyRun = makeFunctionReference<
  "query",
  { suiteId: string; idempotencyKey: string },
  { runId: string } | null
>("testSuites:findSuiteRunByIdempotencyKey");

export function useJourneyRunLaunch(projectId: string, onResult?: (suiteId: string, runId: string) => void) {
  const navigate = useAppNavigate();
  const convex = useConvex();
  const open = (suiteId: string, runId: string) =>
    onResult ? onResult(suiteId, runId) : navigate(buildEvaluatePath({ type: "run-detail", suiteId, runId }));
  return {
    async start(selection: JourneyRunSelection, idempotencyKey: string, capability: JourneyCapability) {
      const runId = await runPinnedJourney(projectId, selection, idempotencyKey, capability);
      open(selection.suiteId, runId);
    },
    async recover(suiteId: string, idempotencyKey: string) {
      const match = await convex.query(findJourneyRun, { suiteId, idempotencyKey });
      if (match) open(suiteId, match.runId);
      return Boolean(match);
    },
  };
}

/**
 * What a suite launch produced. `runIds` are the run documents that were
 * actually created (one per client/model target); `failedCount` is how many
 * targets the platform refused, so a caller can tell "started" from "some
 * of it started".
 */
export type EvalRerunLaunch = {
  status: "started" | "partially_started";
  runIds: string[];
  failedCount: number;
};

type EvalsNavigationContext = "evals" | "ci-evals" | "evaluate";

const resolveEnvironmentAccountServers = makeFunctionReference<
  "query",
  { projectId: string; environmentId: string; serverSource: "environment_only" },
  { servers: Array<{ serverId: string }> }
>("projectEnvironments:resolveEnvironmentForLaunch");

function navigateEvalRoute(route: EvalRoute) {
  navigateApp(buildEvaluatePath(route));
}
import type { RemoteServer } from "@/hooks/useProjects";
import {
  formatMcpConnectServerPrompt,
  formatMcpServerRefsForError,
  isUnresolvableMcpServerRef,
} from "@/lib/mcp-server-display-name";

function getConfiguredTestCaseModelValues(
  testCase: Pick<EvalCase, "models">,
): string[] {
  // Derived from the shared helper so the run path and the credit estimates
  // can never disagree about which models are runnable.
  return getRunnableCaseModels(testCase).map(
    (modelConfig) => `${modelConfig.provider}/${modelConfig.model}`,
  );
}

export function hasUnavailableServers(result: EnsureServersReadyResult) {
  return (
    result.missingServerNames.length > 0 ||
    result.failedServerNames.length > 0 ||
    result.reauthServerNames.length > 0
  );
}

/** User-facing copy when ensureServersReady reports blockers. Never lists raw server ids. */
export function formatEnsureServersReadyError(
  result: EnsureServersReadyResult,
  actionLabel: string,
  projectServers: RemoteServer[] | undefined,
) {
  if (result.missingServerNames.length > 0) {
    // Never list server names/ids in this toast: refs may be legacy Convex
    // ids or other opaque values that read like random strings.
    const n = result.missingServerNames.length;
    const isTest = actionLabel.includes("test case");
    if (n === 1) {
      return isTest
        ? `Unable to ${actionLabel}. This test depends on an MCP server that is no longer in this project.`
        : `Unable to ${actionLabel}. This suite depends on an MCP server that is no longer in this project.`;
    }
    return isTest
      ? `Unable to ${actionLabel}. This test depends on ${n} MCP servers that are no longer in this project.`
      : `Unable to ${actionLabel}. This suite depends on ${n} MCP servers that are no longer in this project.`;
  }

  if (result.reauthServerNames.length > 0) {
    const names = result.reauthServerNames;
    const opts = { remoteServers: projectServers };
    if (
      names.length > 0 &&
      names.every((r) => isUnresolvableMcpServerRef(r, opts))
    ) {
      return `Re-authenticate, then try to ${actionLabel}.`;
    }
    return `Re-authenticate with ${formatMcpServerRefsForError(
      names,
      opts,
    )} to ${actionLabel}.`;
  }

  if (result.failedServerNames.length > 0) {
    const names = result.failedServerNames;
    const errors = names.flatMap((name) => result.failedServerErrors?.[name] ? [result.failedServerErrors[name]] : []);
    if (errors.length > 0) {
      const remaining = names.length - errors.length;
      return errors.join("\n") + (remaining > 0 ? `\nWe couldn't connect to all required servers. Try again to ${actionLabel}.` : "");
    }
    const opts = { remoteServers: projectServers };
    if (
      names.length > 0 &&
      names.every((r) => isUnresolvableMcpServerRef(r, opts))
    ) {
      return `We couldn't connect to a required server. Try again to ${actionLabel}.`;
    }
    return `We couldn't connect to ${formatMcpServerRefsForError(
      names,
      opts,
    )}. Try again to ${actionLabel}.`;
  }

  return `Unable to prepare the required servers to ${actionLabel}.`;
}

function suiteServerConnectionError(
  readiness: EnsureServersReadyResult,
  projectServers: RemoteServer[] | undefined,
) {
  return new EvalServerConnectionError(
    formatEnsureServersReadyError(readiness, "run this suite", projectServers),
    readiness.missingServerNames.length
      ? []
      : [...readiness.failedServerNames, ...readiness.reauthServerNames],
  );
}

export function normalizeSuiteServerRefs(
  serverNamesOrIds: readonly string[] | undefined,
): string[] {
  const rawServerRefs = (serverNamesOrIds ?? []).flatMap((serverRef) =>
    typeof serverRef === "string" && serverRef.trim().length > 0
      ? [serverRef.trim()]
      : [],
  );

  if (rawServerRefs.length === 0) {
    return [];
  }

  if (isHostedMode()) {
    try {
      return normalizeHostedServerNames(rawServerRefs);
    } catch {
      // Fall back to the raw refs if hosted context has not initialized yet.
    }
  }

  return Array.from(new Set(rawServerRefs));
}

/** Options for {@link useEvalHandlers} `handleGenerateTests` (playground: connect, generate, run). */
export type HandleGenerateEvalTestsOptions = {
  /** Review-first authoring: receive validated cases without persisting them. */
  stageCase?: (
    input: import("@/lib/evals/generate-and-persist-tests").CreateEvalTestCaseInput,
  ) => Promise<unknown>;
  /** Required when `runNewCasesAfterGenerate` is true (same object passed to `handleRunTestCase`). */
  suite?: EvalSuite;
  /**
   * When set with `suite`, after persisting new cases, runs them via the same path as
   * the per-row run control (including `ensureServersReady` and model prep).
   */
  runNewCasesAfterGenerate?: boolean;
  /**
   * Optional metadata about the suite's saved server attachment. When
   * provided, threaded through to the backend so the LLM scopes generated
   * cases to that attachment's servers (per-server tests + at least one
   * explicit cross-server test when the attachment spans ≥2 servers).
   */
  serverAttachment?: {
    id?: string;
    name?: string;
    resolvedServerNames: string[];
  };
  /**
   * Optional generation knobs (per-bucket case mix, vary-user-styles) forwarded
   * to the backend. Absent → today's default generation.
   */
  generationOptions?: GenerationOptions;
  /**
   * Environment suites: the environment to generate against. Its servers
   * (group plus pinned plugin servers) are resolved server-side, so the
   * browser's server list and connections are not consulted.
   */
  environmentId?: string;
};

/**
 * Worth opening the limit wall for: an eval-iteration cap, and not a
 * retry-able environment-drift 409 — that one has its own, better message and
 * no upgrade to offer.
 *
 * A fan-out settles per target, so a cap can be one rejection among several.
 * Callers scan the whole failure list with this rather than trusting the first.
 */
function isEvalIterationCap(error: unknown): boolean {
  return (
    getEnvironmentConflictMessage(error) === null &&
    getEvalIterationLimitFromError(error) !== null
  );
}

interface UseEvalHandlersProps {
  mutations: ReturnType<typeof useEvalMutations>;
  selectedSuiteEntry: EvalSuiteOverviewEntry | null;
  selectedSuiteId: string | null;
  selectedTestId: string | null;
  projectId?: string | null;
  /** Owner of the eval-iteration quota. Lets a server-side cap rejection open
   * the same upgrade wall as the client-side pre-check. */
  organizationId?: string | null;
  connectedServerNames?: Set<string>;
  ensureServersReady?: (
    serverNames: string[],
    options?: { allowInteractiveOAuthFlow?: boolean },
  ) => Promise<EnsureServersReadyResult>;
  latestRunBySuiteId?: Map<string, EvalSuiteRun | null>;
  /**
   * Selects the landing view after deleting a test case: `ci-evals` opens
   * the suite's test-cases view; other values open its overview. All handler
   * navigation uses `/evaluate`. Defaults to `evaluate`.
   */
  evalsNavigationContext?: EvalsNavigationContext;
  /** For user-facing server labels (names instead of raw Convex ids). */
  projectServers?: RemoteServer[];
  /** When true, this uses the direct-guest eval playground flow. */
  isDirectGuest?: boolean;
  /** Available models; used to resolve provider when falling back to suite.defaultConfig.modelId. */
  availableModels?: ModelDefinition[];
}

/**
 * Hook for all eval event handlers (rerun, delete, duplicate, etc.)
 */
/**
 * Did this cancel fail because the run had ALREADY stopped?
 *
 * The launch fans out into one run per client-model pairing, and a sibling can
 * settle between render and click. Both paths say so in their own words: the
 * platform route as `notCancellable`, the Convex mutation as a bare
 * `Cannot cancel run with status: …`. Neither leaves anything running, so
 * neither belongs in a count of runs the user still has to worry about.
 */
function isAlreadySettled(reason: unknown): boolean {
  if (isCancelEvalRunError(reason)) return reason.kind === "notCancellable";
  return (
    reason instanceof Error &&
    /Cannot cancel (a )?run/i.test(reason.message)
  );
}

const quickRunInProgress = (status: unknown) =>
  status === "pending" || status === "running";

export function useEvalHandlers({
  mutations,
  selectedSuiteEntry,
  selectedSuiteId,
  selectedTestId,
  projectId = null,
  organizationId = null,
  connectedServerNames,
  ensureServersReady,
  latestRunBySuiteId,
  evalsNavigationContext = "evaluate",
  projectServers,
  isDirectGuest = false,
  availableModels,
}: UseEvalHandlersProps) {
  const convex = useConvex();
  /**
   * The client-side quota pre-check in EvalsTab can pass on a stale read — a
   * teammate spends the last iterations while this user sits on Run — and the
   * server then rejects the start. That rejection is the same wall, so it gets
   * the same decision surface instead of the dead-end toast.
   *
   * Returns whether the wall took the error; callers keep their own toast for
   * everything else.
   */
  const openEvalIterationWall = useCallback(
    (error: unknown): boolean => {
      if (!organizationId) return false;
      if (getEnvironmentConflictMessage(error)) return false;
      const limit = getEvalIterationLimitFromError(error);
      if (!limit) return false;

      usePlanLimitDialogStore.getState().open({
        kind: "evalIterations",
        organizationId,
        used: limit.used,
        allowed: limit.allowed,
        resetsAt: limit.resetsAt,
        windowKind: limit.windowKind,
        origin: "evals",
      });
      return true;
    },
    [organizationId],
  );
  // Resolves the WorkOS token for signed-in users and the guest bearer for
  // guests (project-owning guests included). See use-convex-access-token.
  const getAccessToken = useConvexAccessToken();
  // Environment names for env-suite fan-out toasts/labels only — env plans
  // never derive servers from this list (the server resolves them at launch).
  // Not flag-gated: a suite composed from the strip attaches nameless ad-hoc
  // cells on any deployment that accepts them, and a run labeled by a bare id
  // is not a label. Fan-out width never depended on this list.
  const projectEnvironments = useProjectEnvironments(
    projectId,
    // Ad-hoc rows included: a suite composed from the header bar attaches
    // nameless ones, and a run labeled by a bare id is not a label.
    { includeAdhoc: true },
  );
  // Labels for the run-plan fan-out. Ad-hoc rows have no name, so they are
  // labeled by their client and then disambiguated — two setups on one client
  // would otherwise render as the same string, which is exactly the case the
  // composer makes common.
  const environmentLabelContext = useEnvironmentLabelContext(
    projectId,
    projectEnvironments,
  );
  const labeledProjectEnvironments = useMemo(() => {
    if (!projectEnvironments) return undefined;
    return disambiguateLabels(
      projectEnvironments.map((environment) => ({
        environmentId: environment.environmentId,
        label: environmentLabel(environment, environmentLabelContext),
      })),
    ).map(({ environmentId, label }) => ({ environmentId, name: label }));
  }, [environmentLabelContext, projectEnvironments]);

  // Action states
  const [rerunningSuiteId, setRerunningSuiteId] = useState<string | null>(null);
  const [runningTestCaseId, setRunningTestCaseId] = useState<string | null>(
    null,
  );
  const [replayingRunId, setReplayingRunId] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [deletingSuiteId, setDeletingSuiteId] = useState<string | null>(null);
  const [suiteToDelete, setSuiteToDelete] = useState<EvalSuite | null>(null);
  const [suiteToDeleteHasUnsavedEdits, setSuiteToDeleteHasUnsavedEdits] =
    useState(false);
  const [duplicatingSuiteId, setDuplicatingSuiteId] = useState<string | null>(
    null,
  );
  const [deletingRunId, setDeletingRunId] = useState<string | null>(null);
  const [runToDelete, setRunToDelete] = useState<string | null>(null);
  const [deletingTestCaseId, setDeletingTestCaseId] = useState<string | null>(
    null,
  );
  const [duplicatingTestCaseId, setDuplicatingTestCaseId] = useState<
    string | null
  >(null);
  const [testCaseToDelete, setTestCaseToDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [isGeneratingTests, setIsGeneratingTests] = useState(false);

  const navigateAfterTestCaseMutation = useCallback(
    (
      route:
        | { type: "test-detail"; suiteId: string; testId: string }
        | { type: "test-edit"; suiteId: string; testId: string }
        | {
            type: "suite-overview";
            suiteId: string;
            view?: SuiteOverviewView;
          },
    ) => {
      navigateEvalRoute(route as EvalRoute);
    },
    [],
  );

  // Query to get test cases for a suite
  const getTestCasesForRerun = useCallback(
    async (suiteId: string) => {
      try {
        const testCases = await convex.query(
          "testSuites:listTestCases" as any,
          { suiteId },
        );
        return testCases;
      } catch (error) {
        console.error("Failed to fetch test cases:", error);
        return [];
      }
    },
    [convex],
  );

  const getSuiteExecutionContext = useCallback(
    async (
      suite: EvalSuite,
      // Where "not ready" reasons go; a caller that shows them inline passes
      // its own.
      report: (message: string) => void = (message) =>
        reportEvalRunError("Couldn't start run", message),
    ) => {
      const testCases = (await getTestCasesForRerun(suite._id)) as any[];
      if (!testCases || testCases.length === 0) {
        report("No test cases found in this suite");
        return null;
      }

      const tests: any[] = [];
      const providersNeeded = new Set<string>();
      const isEnvironmentSuite = (suite.environmentIds?.length ?? 0) > 0;

      // Resolve the fallback model definition for cases with no per-case models.
      // Disambiguate by provider when stored, so OpenRouter gpt-4o doesn't
      // resolve to the native OpenAI gpt-4o if their ids collide.
      const suiteDefaultModelDef = suite.defaultConfig?.modelId
        ? (availableModels ?? []).find(
            (m) =>
              String(m.id) === suite.defaultConfig!.modelId &&
              (!suite.defaultConfig!.provider ||
                m.provider === suite.defaultConfig!.provider),
          )
        : undefined;
      // Distinguish "no default set" from "default set but unresolvable"
      // (e.g. model removed, availableModels still loading) so we can show a
      // more useful toast than "add models to your test cases".
      const suiteDefaultUnresolved =
        !!suite.defaultConfig?.modelId && !suiteDefaultModelDef;

      // Note: suite.defaultConfig.systemPrompt / temperature are NOT merged
      // into per-case advancedConfig here. The wire field flows through the
      // server's testCase upsert path and would bake the suite default into
      // every per-case advancedConfig, breaking later edits to the suite
      // default. Runtime application of suite defaults happens server-side
      // (Convex testSuiteRun hostConfigId snapshot).

      let probesSkippedMissingConfig = 0;
      for (const testCase of testCases) {
        // Model-free render checks (a unified case whose steps carry no `prompt`
        // step) carry no models — they must never fall into the LLM fan-out
        // below (a model-free case with a suite default model would otherwise
        // run as an empty-prompt LLM case). The sentinel model/provider strings
        // satisfy the wire schema; the server runs them model-free (routing on
        // the `toolCall` steps).
        const caseSteps = caseStepsForRun(testCase);
        if (isModelFree(caseSteps)) {
          if (caseSteps.length === 0) {
            probesSkippedMissingConfig++;
            continue;
          }
          tests.push({
            title: testCase.title,
            query: "",
            runs: testCase.runs || 1,
            model: "widget-probe",
            provider: "none",
            expectedToolCalls: [],
            steps: caseSteps,
            testCaseId: testCase._id,
          });
          continue;
        }
        const hasModels = testCase.models && testCase.models.length > 0;
        const usesEnvironmentModel = !hasModels && isEnvironmentSuite;
        if (!hasModels && !usesEnvironmentModel && !suiteDefaultModelDef) {
          continue;
        }

        // Use per-case models when present; fall back to suite default model.
        // An environment suite never needs the suite default: the server runs
        // every prompt case on the environment's model (backend
        // `projectTestCasesForEnvironment`), so a model-less case goes out once
        // with a placeholder the server ignores. Resolving the suite default
        // here would block that run whenever it is missing from the picker.
        const modelConfigs: Array<{ model: string; provider: string }> =
          hasModels
            ? testCase.models
            : usesEnvironmentModel
              ? [{ model: "environment-model", provider: "none" }]
              : [
                  {
                    model: suiteDefaultModelDef!.id as string,
                    provider: suiteDefaultModelDef!.provider,
                  },
                ];

        for (const modelConfig of modelConfigs) {
          tests.push({
            title: testCase.title,
            query: testCase.query,
            runs: testCase.runs || 1,
            model: modelConfig.model,
            provider: modelConfig.provider,
            expectedToolCalls: testCase.expectedToolCalls || [],
            isNegativeTest: testCase.isNegativeTest,
            scenario: testCase.scenario,
            expectedOutput: testCase.expectedOutput,
            steps: caseSteps,
            advancedConfig: testCase.advancedConfig,
            matchOptions: testCase.matchOptions,
            testCaseId: testCase._id,
          });

          if (
            !usesEnvironmentModel &&
            !isMCPJamProvidedModel(modelConfig.model, modelConfig.provider)
          ) {
            providersNeeded.add(modelConfig.provider);
          }
        }
      }

      if (tests.length === 0) {
        if (suiteDefaultUnresolved) {
          const label = suite.defaultConfig?.provider
            ? `${suite.defaultConfig.modelId} (${suite.defaultConfig.provider})`
            : suite.defaultConfig?.modelId;
          report(
            `Suite default model ${label} is not available. Re-select it in the suite's default execution config, or add per-case models.`,
          );
        } else if (probesSkippedMissingConfig > 0) {
          // Probe-only suites land here when every probe was skipped above;
          // "add models" would be the wrong prescription for them.
          report(
            "No tests to run. The suite's render checks are missing their configuration.",
          );
        } else {
          report("No tests to run. Please add models to your test cases.");
        }
        return null;
      }

      // Provider secrets are resolved server-side from the organization
      // model-providers config in both hosted and local modes, so we no longer
      // gate runs on client-held tokens.
      const modelApiKeys: Record<string, string> = {};

      return {
        // Effective server list: union of legacy `environment.servers`,
        // per-host attachment picks, AND the suite's standalone server
        // attachment (when set). The runner fallback in
        // `runEvals.serverIds` reads this, so an attachment-only suite
        // would otherwise send `serverIds: []` and fail the backend's
        // `min(1)` validation with HTTP 400.
        suiteServers: normalizeSuiteServerRefs(getEffectiveSuiteServers(suite)),
        testCases,
        tests,
        modelApiKeys,
        providersNeeded,
      };
    },
    [getTestCasesForRerun, availableModels],
  );

  const handleReplayRun = useCallback(
    async (
      suite: EvalSuite,
      run: Pick<EvalSuiteRun, "_id" | "hasServerReplayConfig" | "passCriteria">,
      options?: { minimumPassRate?: number; throwOnFailure?: boolean },
    ) => {
      if (rerunningSuiteId || replayingRunId) {
        if (options?.throwOnFailure)
          throw new Error("Another suite run is already starting.");
        return;
      }
      clearEvalRunError();
      const fail = (message: string) => {
        if (options?.throwOnFailure) throw new Error(message);
        reportEvalRunError("Couldn't replay run", message);
      };

      if (!run.hasServerReplayConfig) {
        fail(
          "This CI run can't be replayed because it doesn't have stored replay config.",
        );
        return;
      }

      const executionContext = await getSuiteExecutionContext(suite, fail);
      if (!executionContext) {
        return;
      }

      const minimumPassRate =
        options?.minimumPassRate ??
        run.passCriteria?.minimumPassRate ??
        suite.defaultPassCriteria?.minimumPassRate ??
        DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT;
      const criteriaNote = `Replay of run ${run._id}. Pass Criteria: Min ${minimumPassRate}% Accuracy`;

      setReplayingRunId(run._id);
      const replayToastId = toast.loading("Replaying run...");

      try {
        // Local guests authenticate via this body token (the guest bearer);
        // hosted guests authenticate via authFetch's Authorization header and
        // `buildEvalConvexAuthPayload` drops this field, so an empty string is
        // harmless there.
        const accessToken = (await getAccessToken()) ?? "";
        const endpoints = getEvalApiEndpoints();
        const response = await authFetch(endpoints.replayRun, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: run._id,
            ...buildEvalConvexAuthPayload(accessToken),
            modelApiKeys:
              Object.keys(executionContext.modelApiKeys).length > 0
                ? executionContext.modelApiKeys
                : undefined,
            passCriteria: {
              minimumPassRate,
            },
            notes: criteriaNote,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          // Same unwrapping the buffered eval paths get from
          // `postEvalRequest`: the cap payload rides under `details`, so
          // throwing the body whole hides it from the limit-wall parser and
          // from `getBillingErrorMessage`. No-op for every other failure.
          let errorBody: unknown = null;
          try {
            errorBody = JSON.parse(errorText);
          } catch {
            // Not JSON; fall through to the generic error below.
          }
          rethrowIfBillingError(errorBody);
          throw new Error(errorText || "Failed to replay eval run");
        }

        const result = await response.json().catch(() => null);

        track("eval_suite_run_started", {
          location: "ci_evals_tab",
          suite_id: suite._id,
          num_test_cases: executionContext.testCases.length,
          num_tests: executionContext.tests.length,
          num_models: executionContext.providersNeeded.size,
          minimum_pass_rate: minimumPassRate,
          replay_source_run_id: run._id,
          replay: true,
        });

        if (result?.suiteId && result?.runId) {
          navigateEvalRoute({
            type: "run-detail",
            suiteId: result.suiteId,
            runId: result.runId,
            insightsFocus: true,
          });
        }

        toast.success("Replay started!", {
          id: replayToastId,
        });
      } catch (error) {
        console.error("Failed to replay evals:", error);
        if (openEvalIterationWall(error)) {
          // The wall carries the message now; leave no orphaned loading toast.
          toast.dismiss(replayToastId);
        } else if (options?.throwOnFailure) {
          toast.dismiss(replayToastId);
          throw new Error(
            getBillingErrorMessage(error, "Failed to replay eval run"),
          );
        } else {
          toast.dismiss(replayToastId);
          reportEvalRunError(
            "Couldn't replay run",
            getBillingErrorMessage(error, "Try replaying the run again."),
          );
        }
      } finally {
        setReplayingRunId(null);
      }
    },
    [
      rerunningSuiteId,
      replayingRunId,
      selectedSuiteEntry,
      getSuiteExecutionContext,
      getAccessToken,
      openEvalIterationWall,
    ],
  );

  // Rerun handler
  const runSuiteRerun = useCallback(
    async (
      suite: EvalSuite,
      options?: {
        /** Agent authoring keeps the editor visible while the suite runs. */
        stayOnPage?: boolean;
        /** Stable key used by the prepared first-run flow across retries. */
        idempotencyKey?: string;
        manualSkills?: { serverId: string; excludedUris: string[] };
        /**
         * Transient per-run override applied uniformly to every test in this
         * suite run. Does NOT mutate the persisted `EvalCase.runs` default.
         * Capped server-side at 10 per test.
         */
        iterationOverride?: number;
        /** Launch temporary project environments without changing suite membership. */
        ephemeralEnvironment?: boolean;
        /**
         * One-off match-options override for this run only. Applied to every
         * test in the run. Does NOT mutate persisted suite/case records.
         */
        matchOptionsOverride?: import("@/shared/eval-matching").EvalMatchOptions;
        /**
         * When true, re-derives suite.hostConfigId from the current server
         * list and persists it. Without this flag, reruns leave the frozen
         * snapshot untouched so newly connected servers cannot contaminate
         * existing suites.
         */
        refreshSnapshot?: boolean;
        /**
         * Run only these cases. Used by "Run test" on the case page, which
         * needs a SUITE run (not a quick run) because the judge is keyed by
         * `suiteRunId`. The plans, cap payload and snapshot handling are
         * otherwise identical to a full rerun.
         *
         * A case-scoped launch also STAYS ON THE PAGE and never takes the
         * replay fallback. Both matter. The Evaluate tab tracks the returned
         * run IDs to request judging after completion. Staying on the case
         * keeps its result visible. And a replay sends the old run
         * id alone — it would silently re-run the whole historical suite
         * instead of the one case that was asked for, spending on tests the
         * author did not launch.
         */
        caseIds?: string[];
        /** The selected case explicitly opts out of launch-triggered judging. */
        skipJudge?: boolean;
        caseLaunchId?: string;
        runAccounts?: SharedEvalAccountSelection[];
        /**
         * Throw a launch failure instead of toasting it, so the Set up run
         * sheet can show it inline and stay open. Unlike `stayOnPage`, the
         * launch still navigates and may still replay.
         */
        throwOnFailure?: boolean;
        /** Replays recorded tool calls with no model; a live run sends no mode. */
        mode?: "frozen";
      },
    ) => {
      const fail = (message: string) => {
        if (options?.throwOnFailure) throw new Error(message);
        reportEvalRunError("Couldn't start run", message);
      };
      if (rerunningSuiteId) {
        if (options?.stayOnPage || options?.throwOnFailure)
          throw new Error("Another suite run is already starting.");
        return;
      }

      // Environment suites launch through the server's authoritative
      // resolution (P0.1): the browser never knows the environment's closed
      // server set, so the legacy server-readiness gates below are skipped.
      // Locally the run route still executes on this inspector's connection
      // pool, so those servers are connected from the environment resolution
      // further down; hosted routes connect them and refuse unreachable ones.
      const isEnvironmentSuite = (suite.environmentIds?.length ?? 0) > 0;

      // Effective servers = flat env.servers ∪ resolved servers across all
      // host attachments. Without this union, a host-only suite would fail
      // the "no servers configured" gate even though the runner can derive
      // servers from each attachment's snapshot at fan-out time.
      const suiteServers = normalizeSuiteServerRefs(
        getEffectiveSuiteServers(suite),
      );
      const latestRun =
        latestRunBySuiteId?.get(suite._id) ??
        (selectedSuiteEntry?.suite._id === suite._id
          ? selectedSuiteEntry.latestRun
          : null);
      // A launch scoped to specific cases must not degrade into a replay of
      // the whole suite: the replay path carries only the old run id.
      const caseScoped = Boolean(options?.caseIds?.length);
      const rerunEligibility = getSuiteReplayEligibility({
        suiteServers,
        connectedServerNames,
        latestRun,
      });

      if (!isEnvironmentSuite && suiteServers.length === 0) {
        if (rerunEligibility.replayableLatestRun?._id && !caseScoped && !options?.manualSkills) {
          if (options?.stayOnPage)
            throw new Error(
              "Live suite servers are unavailable. Connect them before running from eval chat.",
            );
          // Replay uses saved counts and cannot honor a per-run override.
          if (options?.runAccounts?.length) {
            fail("Connect the suite servers before choosing accounts for a run.");
            return;
          }
          if (options?.iterationOverride !== undefined) {
            fail(
              "Replay cannot honor the requested iteration count. Connect the suite servers and try again.",
            );
            return;
          }
          await handleReplayRun(suite, rerunEligibility.replayableLatestRun, {
            throwOnFailure: options?.throwOnFailure,
          });
          return;
        }
        if (options?.stayOnPage)
          throw new Error("Attach a client to this suite before running it.");
        fail("Attach a client to this suite before running it.");
        return;
      }

      if (!isEnvironmentSuite && rerunEligibility.missingServers.length > 0) {
        if (ensureServersReady != null) {
          const readiness = await ensureServersReady(suiteServers);
          if (!hasUnavailableServers(readiness)) {
            // Continue with the live rerun now that the servers are ready.
          } else if (rerunEligibility.replayableLatestRun?._id && !caseScoped && !options?.manualSkills) {
            if (options?.stayOnPage)
              throw new Error(
                "Live suite servers are unavailable. Connect them before running from eval chat.",
              );
            // Replay uses saved counts and cannot honor a per-run override.
            if (options?.runAccounts?.length) {
              fail("Connect the suite servers before choosing accounts for a run.");
              return;
            }
            if (options?.iterationOverride !== undefined) {
              fail(
                "Replay cannot honor the requested iteration count. Connect the suite servers and try again.",
              );
              return;
            }
            await handleReplayRun(suite, rerunEligibility.replayableLatestRun, {
              throwOnFailure: options?.throwOnFailure,
            });
            return;
          } else {
            if (options?.throwOnFailure)
              throw suiteServerConnectionError(readiness, projectServers);
            if (options?.stayOnPage)
              throw new Error(
                formatEnsureServersReadyError(
                  readiness,
                  "run this suite",
                  projectServers,
                ),
              );
            fail(
              formatEnsureServersReadyError(
                readiness,
                "run this suite",
                projectServers,
              ),
            );
            return;
          }
        } else {
          if (options?.stayOnPage)
            throw new Error(
              formatMcpConnectServerPrompt(rerunEligibility.missingServers, {
                remoteServers: projectServers,
                kind: "suite",
              }),
            );
          fail(
            formatMcpConnectServerPrompt(rerunEligibility.missingServers, {
              remoteServers: projectServers,
              kind: "suite",
            }),
          );
          return;
        }
      }

      const executionContext = await getSuiteExecutionContext(
        suite,
        options?.stayOnPage ? undefined : fail,
      );
      if (!executionContext) {
        if (options?.stayOnPage)
          throw new Error(
            "The suite is not ready to run. Check its cases and client configuration.",
          );
        return;
      }

      setRerunningSuiteId(suite._id);

      // Fan-out axis: attached project environments (one run per env, in
      // attach order) win over hostAttachments; otherwise one run request
      // per host so each gets its own snapshot, else the suite's flat
      // server list once as before. Env plans carry NO serverIds — the
      // server resolves the environment's closed set at launch.
      const runPlans = buildSuiteRunPlans(
        suite,
        // Already-resolved display labels, named and ad-hoc alike. The helper's
        // parameter stays a plain `{environmentId, name}`, which keeps that pure
        // module out of the label vocabulary; an id it cannot find still
        // degrades to the raw id exactly as before.
        labeledProjectEnvironments,
        executionContext.suiteServers,
      );

      const runGroupId =
        options?.caseLaunchId ??
        (runPlans.length > 1 ? crypto.randomUUID() : undefined);

      // Shown on click, then turned into the outcome: a success toast fired
      // before the server answered stood next to its own failure.
      const runStartedToastId = toast.loading(
        runPlans.length > 1
          ? `Starting ${runPlans.length} runs across ${
              isEnvironmentSuite ? "environments" : "hosts"
            }…`
          : "Starting run…",
        { id: options?.caseLaunchId },
      );

      const suiteRunStartedAt = Date.now();
      // Thrown as-is by the catch below: it is not a server failure, so the
      // "connect your servers" rewrite must not replace it.
      const caseNotInSuite = new Error("That case is not in this suite.");
      try {
        // The local run route executes on this inspector's connection pool and
        // connects nothing itself, so connect the environments' servers first,
        // as an environment quick run does. Hosted routes connect them. Inside
        // the launch: its guard, its toast and its failure handling cover the
        // wait.
        if (
          isEnvironmentSuite &&
          projectId &&
          !isHostedMode() &&
          ensureServersReady != null
        ) {
          const blocked = await ensureLocalEnvironmentServers({
            convex,
            projectId,
            environmentIds: suite.environmentIds ?? [],
            ensureServersReady,
          });
          if (blocked)
            throw suiteServerConnectionError(blocked, projectServers);
        }

        // Local guests authenticate via this body token (the guest bearer);
        // hosted guests authenticate via authFetch's Authorization header and
        // `mergeHostedServerBatch` strips convexAuthToken, so an empty string
        // is harmless there.
        const accessToken = (await getAccessToken()) ?? "";

        // The suite's own threshold, else the default (70%). Not the latest
        // run's: every past run carries a stamped value, so reading it back
        // would pin a suite with no setting to whatever its first run used.
        const minimumPassRate =
          suite.defaultPassCriteria?.minimumPassRate ??
          DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT;
        const criteriaNote = `Pass Criteria: Min ${minimumPassRate}% Accuracy`;

        const testsPayload = executionContext.tests.map((test) => ({
          title: test.title,
          query: test.query,
          runs: test.runs ?? 1,
          model: test.model,
          provider: test.provider,
          expectedToolCalls: test.expectedToolCalls,
          isNegativeTest: test.isNegativeTest,
          scenario: test.scenario,
          expectedOutput: test.expectedOutput,
          // Unified `steps` are the source of truth for execution. Cap-math
          // counts only `prompt` steps server-side, so model-free render checks
          // (no `prompt` step) stay excluded from the LLM budget; case identity
          // is preserved by forwarding the steps unchanged.
          steps: (test as { steps?: unknown }).steps,
          advancedConfig: test.advancedConfig,
          matchOptions: (test as { matchOptions?: unknown }).matchOptions,
          // Preserve the stable testCaseId set inside
          // getSuiteExecutionContext so the rerun's iteration rows can be
          // linked back to the saved case for "rerun this case" affordances.
          // Dropping it here forced the backend to re-derive linkage by
          // title, which silently broke after a case rename.
          testCaseId: (test as { testCaseId?: string }).testCaseId,
        }));

        // Narrow to the requested cases before anything launches. The server
        // filters its own snapshot by `caseIds` too; sending the whole list
        // would make the run's own payload disagree with what it executes.
        const wantedCaseIds = options?.caseIds;
        if (wantedCaseIds?.length === 0) throw caseNotInSuite;
        const narrowedTests = wantedCaseIds?.length
          ? testsPayload.filter(
              (test) =>
                test.testCaseId && wantedCaseIds.includes(test.testCaseId),
            )
          : testsPayload;
        if (wantedCaseIds?.length && narrowedTests.length === 0) {
          if (options?.stayOnPage || options?.throwOnFailure)
            throw caseNotInSuite;
          setRerunningSuiteId(null);
          toast.dismiss(runStartedToastId);
          reportEvalRunError("Couldn't start run", caseNotInSuite.message);
          return;
        }

        const runAccounts = options?.runAccounts;
        const accountsByTarget = runAccounts?.length && projectId
          ? await Promise.all(runPlans.map(async (plan) => {
              const serverIds = plan.environmentId
                ? (await convex.query(resolveEnvironmentAccountServers, {
                    projectId,
                    environmentId: plan.environmentId,
                    serverSource: "environment_only",
                  })).servers.map((server) => server.serverId)
                : serverIdsForRefs(plan.serverIds, projectServers);
              return runAccounts.filter(({ serverId }) => serverIds.includes(serverId));
            }))
          : undefined;
        const coveredAccounts = new Set(accountsByTarget?.flat());
        if (runAccounts?.some((account) => !coveredAccounts.has(account))) {
          throw new Error("This run doesn't include an MCP server you chose an account for. Clear the account choice or select a client and model that use that server.");
        }

        // Partial-failure tolerant: a failure on one host shouldn't cancel
        // runs already started against other hosts. We collect failures
        // and toast a summary at the end.
        // Open live results as soon as any target accepts the launch. Other
        // targets keep starting independently and join the shared run group.
        let openedRun = false;
        const settled = await Promise.allSettled(
          runPlans.map((plan, index) =>
            trackCaseLaunchTarget(
              options?.caseLaunchId,
              index,
              runEvals({
                projectId,
                suiteId: suite._id,
                suiteName: suite.name,
                suiteDescription: suite.description,
                tests: narrowedTests,
                serverIds: plan.serverIds,
                modelApiKeys:
                  Object.keys(executionContext.modelApiKeys).length > 0
                    ? executionContext.modelApiKeys
                    : undefined,
                convexAuthToken: accessToken,
                passCriteria: { minimumPassRate },
                notes: criteriaNote,
                suiteRerun: true,
                ...(options?.manualSkills ? { manualSkills: options.manualSkills } : {}),
                ...(options?.idempotencyKey
                  ? {
                      idempotencyKey: `${options.idempotencyKey}:${
                        plan.namedHostId ?? plan.environmentId ?? "default"
                      }`,
                    }
                  : {}),
                ...(wantedCaseIds?.length ? { caseIds: wantedCaseIds } : {}),
                ...(accountsByTarget?.[index]?.length ? { runAccounts: accountsByTarget[index] } : {}),
                iterationOverride: options?.iterationOverride,
                matchOptionsOverride: options?.matchOptionsOverride,
                refreshSnapshot: options?.refreshSnapshot,
                ...(plan.namedHostId ? { namedHostId: plan.namedHostId } : {}),
                // Always sent explicitly on env plans — even single-env
                // suites — so the server's authoritative resolution runs.
                ...(plan.environmentId
                  ? {
                      environmentId: plan.environmentId,
                      ...(options?.ephemeralEnvironment
                        ? { ephemeralEnvironment: true }
                        : {}),
                    }
                  : {}),
                ...(runGroupId ? { runGroupId } : {}),
                ...(options?.mode === "frozen" ? { mode: "frozen" as const } : {}),
              }),
            ).then((response) => {
              const runId = response?.runId;
              if (
                !options?.stayOnPage &&
                !caseScoped &&
                !openedRun &&
                typeof runId === "string" &&
                runId.length > 0
              ) {
                openedRun = true;
                navigateEvalRoute({
                  type: "run-detail",
                  suiteId: suite._id,
                  runId,
                });
              }
              return response;
            }),
          ),
        );

        const failures = settled
          .map((result, index) =>
            result.status === "rejected"
              ? { plan: runPlans[index], reason: result.reason }
              : null,
          )
          .filter(
            (
              entry,
            ): entry is { plan: (typeof runPlans)[number]; reason: unknown } =>
              entry !== null,
          );

        // Track suite run started (once per fan-out batch; per-target
        // multiplicity is captured in the iteration data).
        //
        // `num_hosts` counts PLANS and is kept verbatim for dashboard
        // compatibility — but for an environment suite a plan is an
        // ENVIRONMENT, and two environments sharing one host would land in
        // host analytics as two hosts. `fan_out_axis` + `num_environments`
        // make the axis explicit so host metrics can exclude env fan-outs
        // instead of silently absorbing (and double-counting) them.
        const fanOutAxis = isEnvironmentSuite ? "environment" : "host";
        const numEnvironments = isEnvironmentSuite ? runPlans.length : 0;
        track("eval_suite_run_started", {
          location: "evals_tab",
          suite_id: suite._id,
          num_test_cases: executionContext.testCases.length,
          num_tests: executionContext.tests.length,
          num_models: executionContext.providersNeeded.size,
          minimum_pass_rate: minimumPassRate,
          num_hosts: runPlans.length,
          fan_out_axis: fanOutAxis,
          num_environments: numEnvironments,
          // A batch where every launch was rejected isn't the first run.
          after_tour:
            failures.length < runPlans.length &&
            takeFirstRunAfterTour(suite._id),
        });

        track("eval_suite_run_start_requests_completed", {
          location: "evals_tab",
          suite_id: suite._id,
          num_test_cases: executionContext.testCases.length,
          num_tests: executionContext.tests.length,
          num_hosts: runPlans.length,
          num_succeeded_hosts: runPlans.length - failures.length,
          num_failed_hosts: failures.length,
          all_succeeded: failures.length === 0,
          duration_ms: Date.now() - suiteRunStartedAt,
          fan_out_axis: fanOutAxis,
          num_environments: numEnvironments,
        });

        // "client" vs "environment": a fan-out plan is one environment for an
        // environment suite and one client otherwise — the toasts must name
        // the axis the user actually selected.
        const targetNoun = isEnvironmentSuite ? "environment" : "client";
        if (failures.length === 0) {
          toast.success(
            runPlans.length > 1
              ? `All ${runPlans.length} ${targetNoun} runs started.`
              : "Eval run started!",
            { id: runStartedToastId },
          );
        } else if (failures.length < runPlans.length) {
          // A cap can reject one target while others launch. This branch never
          // throws, so the outer catch — and the wall with it — would never
          // see it. Scan every failure, not just the first.
          if (
            openEvalIterationWall(
              failures.find((failure) => isEvalIterationCap(failure.reason))
                ?.reason,
            )
          ) {
            // "Starting N runs…" fired before any of them were accepted, so it
            // overstates the moment the wall says one was refused. The
            // failure-count toast below is the accurate version — it names how
            // many of the N actually launched.
            toast.dismiss(runStartedToastId);
          }
          const failedHostNames = failures
            .map(
              (failure) =>
                failure.plan.environmentName ??
                failure.plan.hostName ??
                "(unnamed client)",
            )
            .join(", ");
          // An environment-drift 409 is retry-able and has a specific cause;
          // the generic "N of M runs failed" summary buries it, so name it.
          const conflict = failures
            .map((failure) => getEnvironmentConflictMessage(failure.reason))
            .find((message): message is string => message !== null);
          toast.dismiss(runStartedToastId);
          reportEvalRunError(
            "Some runs couldn't start",
            conflict
              ? `${failures.length} of ${runPlans.length} ${targetNoun} runs failed (${failedHostNames}): ${conflict}`
              : `${failures.length} of ${runPlans.length} ${targetNoun} runs failed: ${failedHostNames}`,
          );
        } else {
          // All failed — surface one error for actionable detail. Prefer an
          // environment-drift 409 wherever it sits in the list, exactly as the
          // partial-failure branch above does: throwing `failures[0]` blind
          // would bury a retry-able ENVIRONMENT_REVISION_CONFLICT carried by a
          // later plan behind whatever generic error happened to come first.
          // A cap outranks a drift 409: the 409 is retry-able, the cap is not,
          // and only the cap has a next step (upgrade or wait for the reset).
          // Without this it could sit at index 2 behind a generic error and
          // never reach the wall.
          const capFailure = failures.find((failure) =>
            isEvalIterationCap(failure.reason),
          );
          const conflictFailure = failures.find(
            (failure) => getEnvironmentConflictMessage(failure.reason) !== null,
          );
          const firstError = (capFailure ?? conflictFailure ?? failures[0])
            ?.reason;
          throw firstError instanceof Error
            ? firstError
            : new Error(String(firstError ?? `All ${targetNoun} runs failed`));
        }
        // ONE shape for every launch. The prepared first-run flow reads
        // `failedCount`; the case-scoped "Run test" path reads `runIds` to
        // request judging once the run lands. Returning a bare id list on one
        // path and this record on the other made every caller narrow a union.
        const launch: EvalRerunLaunch = {
          status: failures.length ? "partially_started" : "started",
          runIds: settled.flatMap((result) => {
            const runId =
              result.status === "fulfilled"
                ? (result.value as { runId?: unknown } | null)?.runId
                : undefined;
            return typeof runId === "string" && runId.length > 0 ? [runId] : [];
          }),
          failedCount: failures.length,
        };
        return launch;
      } catch (error) {
        console.error("Failed to rerun evals:", error);
        if (error === caseNotInSuite) {
          toast.dismiss(runStartedToastId);
          throw error;
        }
        if (openEvalIterationWall(error)) {
          // The "Starting run…" toast above would sit next to the wall,
          // claiming the run is on its way.
          toast.dismiss(runStartedToastId);
          if (options?.stayOnPage || options?.throwOnFailure) throw error;
        } else {
          // An environment suite has no browser-side server list to prompt
          // about — the backend resolved the set — so a "connect your servers"
          // message would name servers this run never asked for. Its 409 says
          // what is actually wrong (no group picked, a group that is gone), so
          // that sentence is what reaches the user.
          const launchMessage = isEnvironmentSuite
            ? convexErrMessage(error, "Failed to start eval run")
            : options?.stayOnPage
              ? formatMcpConnectServerPrompt(rerunEligibility.missingServers, {
                  remoteServers: projectServers,
                  kind: "suite",
                })
              : getEnvironmentConflictMessage(error) ??
                getBillingErrorMessage(error, "Failed to start eval run");
          // A refusal under the organization's AI key policy names every
          // dependency that can't run on its providers: it goes through
          // whole, so the run sheet can list them, and a toast says all of it.
          const policyRefusal = aiLaunchRefusalSentence(error);
          const message = policyRefusal ?? launchMessage;
          if (options?.stayOnPage || options?.throwOnFailure) {
            toast.dismiss(runStartedToastId);
            if (policyRefusal || error instanceof EvalServerConnectionError) throw error;
            throw withLaunchReason(new Error(message), error);
          }
          toast.dismiss(runStartedToastId);
          reportEvalRunError("Couldn't start run", message);
        }
        if (options?.stayOnPage) throw error;
      } finally {
        setRerunningSuiteId(null);
      }
    },
    [
      rerunningSuiteId,
      selectedSuiteEntry,
      latestRunBySuiteId,
      connectedServerNames,
      ensureServersReady,
      convex,
      getAccessToken,
      projectId,
      projectServers,
      labeledProjectEnvironments,
      getSuiteExecutionContext,
      handleReplayRun,
      openEvalIterationWall,
      convex,
    ],
  );

  // `rerunningSuiteId` is state set only after the server readiness awaits,
  // so a second click while servers connect would pass its check and launch
  // twice. This lock is taken synchronously and released on every exit.
  const rerunInFlightRef = useRef(false);
  const handleRerun = useCallback(
    async (...args: Parameters<typeof runSuiteRerun>) => {
      if (rerunInFlightRef.current) {
        if (args[1]?.stayOnPage || args[1]?.throwOnFailure)
          throw new Error("Another suite run is already starting.");
        return;
      }
      rerunInFlightRef.current = true;
      clearEvalRunError();
      try {
        return await runSuiteRerun(...args);
      } finally {
        rerunInFlightRef.current = false;
      }
    },
    [runSuiteRerun],
  );

  const handleRunTestCase = useCallback(
    async (
      suite: EvalSuite,
      testCase: EvalCase,
      options?: {
        location?: string;
        selectedModel?: string | null;
        /** When true, omits the usual per-run success toasts (errors still surface). */
        suppressCompletionToasts?: boolean;
        /**
         * Transient per-run override for the number of iterations. Wired to
         * `testCaseOverrides.runs`; does NOT mutate the persisted
         * `EvalCase.runs` default. Capped server-side at 10.
         */
        iterationOverride?: number;
        namedHostId?: string;
      },
    ) => {
      if (runningTestCaseId || rerunningSuiteId || replayingRunId) {
        return null;
      }
      clearEvalRunError();

      // Widget probes have no single-case quick-run path yet: the
      // run-test-case endpoints only execute model-driven cases, and probes
      // intentionally carry no models. Without this branch the model guard
      // below would surface a misleading "Add a model first".
      if (isModelFree(testCase.steps)) {
        toast.info("Render checks run with the full suite or on its schedule.");
        return null;
      }

      // An ENVIRONMENT suite runs its environments. The case's authored models
      // and the suite's legacy server fields play no part: the server resolves
      // each environment's model, client and servers itself. Every target is
      // resolved to an environment before any of them runs.
      const environmentSuite = (suite.environmentIds?.length ?? 0) > 0;
      let environmentRun: Awaited<
        ReturnType<typeof planEnvironmentSuiteCaseRun>
      > | null = null;
      if (environmentSuite) {
        if (isDirectGuest || !projectId) {
          reportEvalRunError(
            "Sign in required",
            "Sign in to run this suite's environments.",
          );
          return null;
        }
        try {
          environmentRun = await planEnvironmentSuiteCaseRun(convex, {
            projectId,
            suite,
            selectedModel: options?.selectedModel ?? null,
            namedHostId: options?.namedHostId,
          });
        } catch (error) {
          reportEvalRunError(
            "Couldn't prepare environments",
            formatUserError(
              error,
              "Couldn't prepare this suite's environments. Try again.",
            ),
          );
          return null;
        }
      }

      const modelValuesToRun = environmentRun
        ? environmentRun.targets.map((target) => target.key)
        : options?.selectedModel
          ? [options.selectedModel]
          : getConfiguredTestCaseModelValues(testCase);
      if (
        !environmentRun &&
        (modelValuesToRun.length === 0 ||
          !getDefaultTestCaseModelValue(testCase))
      ) {
        reportEvalRunError("Model required", "Add a model before running this case.");
        return null;
      }

      const isMultiModelRun =
        !options?.selectedModel && modelValuesToRun.length > 1;
      // Legacy suites only: an environment suite's servers come from its
      // environments, resolved server-side, never from these fields.
      const runPlan = environmentRun
        ? null
        : getSelectedSuiteHostRunPlan(suite, options?.namedHostId);
      const suiteServers = runPlan
        ? normalizeSuiteServerRefs(runPlan.serverIds)
        : [];
      if (runPlan) {
        const disconnectedSuiteServers = suiteServers.filter(
          (serverName) => !connectedServerNames?.has(serverName),
        );

        if (suiteServers.length === 0) {
          reportEvalRunError(
            "Client required",
            "Attach a client to this suite before running it.",
          );
          return null;
        }

        if (disconnectedSuiteServers.length > 0) {
          if (ensureServersReady != null) {
            const readiness = await ensureServersReady(suiteServers);
            if (hasUnavailableServers(readiness)) {
              reportEvalRunError(
                "Servers unavailable",
                formatEnsureServersReadyError(
                  readiness,
                  "run this test case",
                  projectServers,
                ),
              );
              return null;
            }
          } else {
            reportEvalRunError(
              "Servers not connected",
              formatMcpConnectServerPrompt(disconnectedSuiteServers, {
                remoteServers: projectServers,
                kind: "test-case",
              }),
            );
            return null;
          }
        }
      }

      setRunningTestCaseId(testCase._id);

      try {
        const testCaseOverrides =
          options?.iterationOverride !== undefined
            ? { runs: options.iterationOverride }
            : undefined;
        let preparedResults: Array<
          PromiseSettledResult<
            | Awaited<ReturnType<typeof prepareSingleTestCaseRun>>
            | Awaited<ReturnType<typeof prepareEnvironmentTestCaseRun>>
          >
        >;
        if (environmentRun) {
          // One backend call derives every new environment before anything
          // runs; a refused target stops the whole Run.
          const environmentIds = await resolveQuickRunEnvironments(convex, {
            projectId: projectId!,
            plans: environmentRun.plans,
          });
          // The local run route executes on this inspector's connection pool
          // and connects nothing itself, so connect the environments' servers
          // first, as a legacy quick run does. Hosted routes connect them.
          if (!isHostedMode() && ensureServersReady != null) {
            const blocked = await ensureLocalEnvironmentServers({
              convex,
              projectId: projectId!,
              environmentIds: environmentIds.values(),
              ensureServersReady,
            });
            if (blocked) {
              reportEvalRunError(
                "Servers unavailable",
                formatEnsureServersReadyError(
                  blocked,
                  "run this test case",
                  projectServers,
                ),
              );
              return null;
            }
          }
          preparedResults = await Promise.allSettled(
            environmentRun.targets.map((target) =>
              prepareEnvironmentTestCaseRun({
                projectId: projectId!,
                testCase,
                environmentId: environmentIds.get(target.key)!,
                modelValue: target.key,
                getAccessToken,
                testCaseOverrides,
                idempotencyKey: `quick-run:${crypto.randomUUID()}`,
              }),
            ),
          );
        } else {
          preparedResults = await Promise.allSettled(
            modelValuesToRun.map((selectedModel) =>
              prepareSingleTestCaseRun({
                projectId: isDirectGuest ? null : projectId,
                suite: {
                  environment: {
                    ...suite.environment,
                    servers: suiteServers,
                  },
                },
                testCase,
                getAccessToken,
                selectedModel,
                namedHostId: runPlan!.namedHostId,
                testCaseOverrides,
              }),
            ),
          );
        }
        const preparedRuns = preparedResults.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        const preparationFailures = preparedResults.flatMap((result, index) =>
          result.status === "rejected"
            ? [
                {
                  modelValue: modelValuesToRun[index]!,
                  error: result.reason,
                },
              ]
            : [],
        );
        const preparationFailureRuns = preparationFailures.map(({ modelValue }) => ({
          modelValue,
          success: false,
          iteration: null,
          executionSummary: {
            total: 1,
            completed: 0,
            failed: 1,
            inProgress: 0,
            iterations: [{ status: "setup_failed" as const, result: "failed" }],
          },
        }));

        for (const failure of preparationFailures) {
          console.error(
            `Failed to prepare test case for model ${failure.modelValue}:`,
            failure.error,
          );
        }

        if (preparedRuns.length === 0) {
          reportEvalRunError(
            "Couldn't run test case",
            getBillingErrorMessage(
              preparationFailures[0]?.error,
              "Try running the test case again.",
            ),
          );
          return isMultiModelRun
            ? { iteration: null, runs: preparationFailureRuns }
            : preparationFailureRuns[0] ?? null;
        }

        const afterTour = isAwaitingFirstRunAfterTour(suite._id);
        const runResults = await Promise.all(
          preparedRuns.map(async (preparedRun) => {
            track("eval_test_case_run_started", {
              location: options?.location ?? "test_case_list_sidebar",
              suite_id: suite._id,
              test_case_id: testCase._id,
              model: preparedRun.modelValue,
              after_tour: afterTour,
            });

            try {
              const data = await runEvalTestCase({
                ...preparedRun.request,
                skipLastMessageRunUpdate: isMultiModelRun || undefined,
              });
              const iteration = data?.iteration;
              const executionSummary: QuickRunExecutionSummary | undefined =
                data?.executionSummary;
              const aggregate = executionSummary
                ? summarizeQuickRunExecution(executionSummary)
                : null;
              const completionSettled = aggregate
                ? aggregate.settled
                : data?.success === false;

              if (completionSettled) {
                const startedAt = iteration?.startedAt ?? iteration?.createdAt;
                const completedAt =
                  iteration?.updatedAt ?? iteration?.createdAt;
                const durationCoversFullBatch = executionSummary
                  ? executionSummary.total === 1 &&
                    executionSummary.iterations?.length === 1 &&
                    executionSummary.iterations[0]?.iterationId === iteration?._id
                  : Boolean(iteration?._id);
                const durationMs =
                  durationCoversFullBatch && startedAt && completedAt
                    ? Math.max(completedAt - startedAt, 0)
                    : undefined;
                const result = aggregate
                  ? aggregate.analyticsResult
                  : data?.success === false
                    ? "execution_failed"
                    : iteration?.result || "unknown";

                track("eval_test_case_run_completed", {
                  location: options?.location ?? "test_case_list_sidebar",
                  suite_id: suite._id,
                  test_case_id: testCase._id,
                  model: preparedRun.modelValue,
                  result,
                  ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
                });
              }

              return {
                ok: true as const,
                modelValue: preparedRun.modelValue,
                data,
              };
            } catch (error) {
              console.error(
                `Failed to run test case for model ${preparedRun.modelValue}:`,
                error,
              );
              return {
                ok: false as const,
                modelValue: preparedRun.modelValue,
                error,
              };
            }
          }),
        );

        const savedRuns = runResults.filter(
          (
            result,
          ): result is {
            ok: true;
            modelValue: string;
            data: any;
          } => result.ok,
        );
        const activeRuns = savedRuns.filter((run) => {
          const summary = run.data?.executionSummary;
          return summary
            ? summary.inProgress > 0 && summary.failed === 0
            : quickRunInProgress(run.data?.iteration?.status);
        });
        const successfulRuns = savedRuns.filter((run) => {
          const summary = run.data?.executionSummary;
          return (
            run.data?.success !== false &&
            (summary
              ? summary.total > 0 &&
                summary.inProgress === 0 &&
                summary.failed === 0 &&
                (summary.skipped ?? 0) === 0 &&
                (summary.unavailable ?? 0) === 0 &&
                summary.completed === summary.total
              : !quickRunInProgress(run.data?.iteration?.status))
          );
        });
        if (successfulRuns.length > 0) takeFirstRunAfterTour(suite._id);
        const failedRuns = runResults.filter(
          (
            result,
          ): result is {
            ok: false;
            modelValue: string;
            error: unknown;
          } => !result.ok,
        );
        const requestFailureRuns = failedRuns.map(({ modelValue, error }) => ({
          modelValue,
          success: false,
          iteration: null,
          message: getBillingErrorMessage(
            error,
            "Couldn't run the test case. Try again.",
          ),
          executionSummary: {
            total: 0,
            completed: 0,
            failed: 0,
            inProgress: 0,
            iterations: [],
          },
        }));
        const totalModelsRequested = modelValuesToRun.length;
        const totalFailedRuns = [
          ...preparationFailures.map(({ modelValue, error }) => ({
            ok: false as const,
            modelValue,
            error,
          })),
          ...failedRuns,
          ...savedRuns.filter((run) => run.data?.success === false).map((run) => ({
            error: new Error(run.data.message),
          })),
        ];

        // Each per-model rejection is caught inside the map above, so a
        // server-side cap rejection lands here instead of the outer catch.
        // Give it the same wall the suite rerun gets; `some` stops at the
        // first failure the wall takes.
        const evalIterationWallOpened = totalFailedRuns.some((failure) =>
          openEvalIterationWall(failure.error),
        );

        if (!options?.suppressCompletionToasts) {
          if (activeRuns.length > 0) {
            const message = isMultiModelRun
              ? `${successfulRuns.length} completed, ${activeRuns.length} in progress, ${totalFailedRuns.length} failed.`
              : "The quick run is still in progress.";
            if (totalFailedRuns.length) reportEvalRunError("Some runs failed", message);
            else toast.info(message);
          } else if (successfulRuns.length === totalModelsRequested) {
            toast.success(
              isMultiModelRun
                ? `Test completed across ${totalModelsRequested} models!`
                : successfulRuns[0]?.data?.message ?? "Test completed successfully!",
            );
          } else if (successfulRuns.length > 0) {
            // Kept even when the wall opened: it reports how many models did
            // land, which the wall doesn't say.
            reportEvalRunError(
              "Some models failed",
              `${successfulRuns.length}/${totalModelsRequested} model${
                totalModelsRequested === 1 ? "" : "s"
              } completed successfully.`,
            );
          } else if (!evalIterationWallOpened) {
            reportEvalRunError(
              "Couldn't run test case",
              getBillingErrorMessage(
                totalFailedRuns[0]?.error,
                "Try running the test case again.",
              ),
            );
          }
        } else if (totalFailedRuns.length && successfulRuns.length === 0 && !evalIterationWallOpened) {
          reportEvalRunError(
            "Couldn't run test case",
            getBillingErrorMessage(
              totalFailedRuns[0]?.error,
              "Try running the test case again.",
            ),
          );
        }

        if (isMultiModelRun) {
          const firstSuccessfulIteration =
            successfulRuns.find((result) => result.data?.iteration?._id)?.data
              ?.iteration ??
            savedRuns[0]?.data?.iteration ??
            null;
          return {
            iteration: firstSuccessfulIteration,
            runs: [
              ...preparationFailureRuns,
              ...requestFailureRuns,
              ...savedRuns.map((result) => ({
                ...result.data,
                modelValue: result.modelValue,
              })),
            ],
          };
        }

        return savedRuns[0]?.data ?? null;
      } catch (error) {
        console.error("Failed to run test case:", error);
        if (!openEvalIterationWall(error)) {
          reportEvalRunError(
            "Couldn't run test case",
            getBillingErrorMessage(error, "Try running the test case again."),
          );
        }
        return null;
      } finally {
        setRunningTestCaseId(null);
      }
    },
    [
      runningTestCaseId,
      rerunningSuiteId,
      replayingRunId,
      projectId,
      getAccessToken,
      connectedServerNames,
      ensureServersReady,
      projectServers,
      isDirectGuest,
      openEvalIterationWall,
      convex,
    ],
  );

  // Delete handler - opens confirmation modal
  const handleDelete = useCallback(
    (suite: EvalSuite, options?: { hasUnsavedEdits?: boolean }) => {
      if (deletingSuiteId) return;
      setSuiteToDeleteHasUnsavedEdits(options?.hasUnsavedEdits === true);
      setSuiteToDelete(suite);
    },
    [deletingSuiteId],
  );

  // Confirm deletion - actually performs the deletion
  // Returns whether the delete actually committed (agent tooling propagates a
  // real failure from this; the UI dialog ignores the return).
  const confirmDelete = useCallback(async (): Promise<boolean> => {
    if (!suiteToDelete || deletingSuiteId) return false;

    setDeletingSuiteId(suiteToDelete._id);

    try {
      await mutations.deleteSuiteMutation({ suiteId: suiteToDelete._id });
      toast.success("Test suite deleted successfully");

      // If we're viewing this suite, go back to the list
      if (selectedSuiteId === suiteToDelete._id) {
        navigateEvalRoute({ type: "list" });
      }

      setSuiteToDelete(null);
      return true;
    } catch (error) {
      console.error("Failed to delete suite:", error);
      toast.error(getBillingErrorMessage(error, "Failed to delete test suite"));
      return false;
    } finally {
      setDeletingSuiteId(null);
    }
  }, [
    suiteToDelete,
    deletingSuiteId,
    mutations.deleteSuiteMutation,
    selectedSuiteId,
  ]);

  // Duplicate suite handler
  const handleDuplicateSuite = useCallback(
    async (suite: EvalSuite) => {
      if (duplicatingSuiteId) return;

      setDuplicatingSuiteId(suite._id);

      try {
        const newSuite = await mutations.duplicateSuiteMutation({
          suiteId: suite._id,
        });
        toast.success("Test suite duplicated successfully");

        // Track suite duplicated
        if (newSuite && newSuite._id) {
          track("eval_suite_duplicated", {
            location: "evals_tab",
            original_suite_id: suite._id,
            new_suite_id: newSuite._id,
          });
        }

        // Navigate to the new duplicated suite
        if (newSuite && newSuite._id) {
          navigateEvalRoute({
            type: "suite-overview",
            suiteId: newSuite._id,
          });
        }
      } catch (error) {
        console.error("Failed to duplicate suite:", error);
        toast.error(
          getBillingErrorMessage(
            error,
            "Couldn't duplicate the test suite. Try again.",
          ),
        );
      } finally {
        setDuplicatingSuiteId(null);
      }
    },
    [duplicatingSuiteId, mutations.duplicateSuiteMutation],
  );

  // Cancel handler
  //
  // Takes one run id or several. A single launch fans out into one run per
  // client-model pairing, and the Convex mutation is per-run, so the surfaces
  // that show a whole launch (the run page, the suite page, a runs-table row)
  // hand us every in-progress id at once. `Promise.allSettled` rather than
  // `Promise.all`: a sibling that settled between render and click throws
  // `Cannot cancel run with status: …`, and that must not hide the cancels
  // that did land.
  /**
   * Stop ONE run, preferring the platform route over the raw Convex mutation.
   *
   * The route checks the run belongs to this project and is idempotent on a run
   * already cancelled, neither of which the mutation can do. Two cases still
   * belong to the mutation: a direct guest, who the v1 guest allowlist refuses
   * at the boundary — calling the route would turn a "sign in to use this"
   * message into a bare 401 — and a surface with no project id. A deployment
   * that predates the route falls back the same way, so an older build keeps
   * cancelling instead of reporting a failure the user cannot act on.
   */
  const cancelOneRun = useCallback(
    async (id: string) => {
      const viaMutation = () => mutations.cancelRunMutation({ runId: id });
      if (isDirectGuest || !projectId) return await viaMutation();
      try {
        return await cancelEvalRun({ projectId, runId: id });
      } catch (error) {
        if (isCancelEvalRunError(error) && error.kind === "routeUnavailable") {
          return await viaMutation();
        }
        throw error;
      }
    },
    [isDirectGuest, projectId, mutations.cancelRunMutation],
  );

  const handleCancelRun = useCallback(
    async (runId: string | readonly string[]) => {
      if (cancellingRunId) return;

      const runIds = typeof runId === "string" ? [runId] : [...runId];
      if (runIds.length === 0) return;

      setCancellingRunId(runIds[0]);
      clearEvalRunError();

      try {
        const outcomes = await Promise.allSettled(
          runIds.map((id) => cancelOneRun(id)),
        );
        // A pairing that settled between render and click is NOT a failure —
        // nothing was left running, which is the state the click asked for.
        // Every other rejection is a run still burning spend, and saying
        // "cancelled successfully" over it is the one report the user cannot
        // recover from: they walk away believing it stopped.
        const stillRunning = outcomes.flatMap((outcome) =>
          outcome.status === "rejected" && !isAlreadySettled(outcome.reason)
            ? [outcome.reason]
            : [],
        );
        if (stillRunning.length === 0) {
          toast.success("Run cancelled successfully");
        } else if (stillRunning.length < runIds.length) {
          console.error("Failed to cancel some runs:", stillRunning);
          toast.warning(
            `Stopped ${runIds.length - stillRunning.length} of ${runIds.length} runs. ${stillRunning.length} could not be stopped.`,
          );
        } else {
          console.error("Failed to cancel run:", stillRunning[0]);
          reportEvalRunError(
            "Couldn't cancel run",
            getBillingErrorMessage(
              stillRunning[0],
              "Try cancelling the run again.",
            ),
          );
        }
      } finally {
        setCancellingRunId(null);
      }
    },
    [cancellingRunId, cancelOneRun],
  );

  // Delete run handler - opens confirmation modal (for single run from detail view)
  const handleDeleteRun = useCallback(
    (runId: string) => {
      if (deletingRunId) return;
      setRunToDelete(runId);
    },
    [deletingRunId],
  );

  // Direct delete function - actually performs the deletion (for batch delete)
  const directDeleteRun = useCallback(
    async (runId: string) => {
      try {
        await mutations.deleteRunMutation({ runId });
      } catch (error) {
        console.error("Failed to delete run:", error);
        throw error;
      }
    },
    [mutations.deleteRunMutation],
  );

  // Confirm run deletion - actually performs the deletion
  const confirmDeleteRun = useCallback(async () => {
    if (!runToDelete || deletingRunId) return;

    setDeletingRunId(runToDelete);

    try {
      await mutations.deleteRunMutation({ runId: runToDelete });
      toast.success("Run deleted successfully");
      setRunToDelete(null);
    } catch (error) {
      console.error("Failed to delete run:", error);
      toast.error(getBillingErrorMessage(error, "Failed to delete run"));
    } finally {
      setDeletingRunId(null);
    }
  }, [runToDelete, deletingRunId, mutations.deleteRunMutation]);

  // New cases are NOT written to Convex on click. Doing so polluted suites
  // with "Untitled" cases every time the New case menu was opened. Instead we
  // open the editor on a client-side draft (testId sentinel `draft:<kind>`);
  // the editor persists via `createTestCase` only when the user presses Save.
  // See ./draft-test-case.ts and test-template-editor's draft handling.
  const handleCreateTestCase = useCallback(
    (suiteId: string) => {
      navigateAfterTestCaseMutation({
        type: "test-edit",
        suiteId,
        testId: draftTestCaseId("prompt"),
      });
    },
    [navigateAfterTestCaseMutation],
  );

  const handleDescribeTestCase = useCallback(
    (suiteId: string) => {
      navigateAfterTestCaseMutation({
        type: "test-edit",
        suiteId,
        testId: draftTestCaseId("describe"),
      });
    },
    [navigateAfterTestCaseMutation],
  );

  // Record = run-once-then-adopt, not the widget recorder. Same unsaved
  // draft path as Write; the editor focuses the prompt and surfaces adopt
  // after the first Quick Run.
  const handleRecordTestCase = useCallback(
    (suiteId: string) => {
      navigateAfterTestCaseMutation({
        type: "test-edit",
        suiteId,
        testId: draftTestCaseId("record"),
      });
    },
    [navigateAfterTestCaseMutation],
  );

  // Handle delete test case - opens confirmation modal
  const handleDeleteTestCase = useCallback(
    (testCaseId: string, testCaseTitle: string) => {
      if (deletingTestCaseId) return;
      setTestCaseToDelete({ id: testCaseId, title: testCaseTitle });
    },
    [deletingTestCaseId],
  );

  /** Perform deletion only (no modal). Used for playground batch delete. */
  const directDeleteTestCase = useCallback(
    async (testCaseId: string) => {
      await mutations.deleteTestCaseMutation({ testCaseId });
      track("eval_test_case_deleted", {
        location: "evals_tab_batch",
        suite_id: selectedSuiteId ?? null,
        test_case_id: testCaseId,
      });
    },
    [mutations.deleteTestCaseMutation, selectedSuiteId],
  );

  // Confirm test case deletion
  const confirmDeleteTestCase = useCallback(async () => {
    if (!testCaseToDelete || deletingTestCaseId) return;

    setDeletingTestCaseId(testCaseToDelete.id);

    try {
      await mutations.deleteTestCaseMutation({
        testCaseId: testCaseToDelete.id,
      });
      track("eval_test_case_deleted", {
        location: "evals_tab",
        suite_id: selectedSuiteId ?? null,
        test_case_id: testCaseToDelete.id,
      });
      toast.success("Test case deleted successfully");

      // If we're viewing this test case, navigate back to suite overview
      if (selectedTestId === testCaseToDelete.id && selectedSuiteId) {
        navigateAfterTestCaseMutation(
          evalsNavigationContext === "ci-evals"
            ? {
                type: "suite-overview",
                suiteId: selectedSuiteId,
                view: "test-cases",
              }
            : {
                type: "suite-overview",
                suiteId: selectedSuiteId,
              },
        );
      }

      setTestCaseToDelete(null);
    } catch (error) {
      console.error("Failed to delete test case:", error);
      toast.error(getBillingErrorMessage(error, "Failed to delete test case"));
    } finally {
      setDeletingTestCaseId(null);
    }
  }, [
    testCaseToDelete,
    deletingTestCaseId,
    mutations.deleteTestCaseMutation,
    selectedTestId,
    selectedSuiteId,
    evalsNavigationContext,
    navigateAfterTestCaseMutation,
  ]);

  // Duplicate test case handler
  const handleDuplicateTestCase = useCallback(
    async (testCaseId: string, suiteId: string) => {
      if (duplicatingTestCaseId) return;

      setDuplicatingTestCaseId(testCaseId);

      try {
        const newTestCase = await mutations.duplicateTestCaseMutation({
          testCaseId,
        });
        toast.success("Test case duplicated successfully");

        // Track test case duplicated
        if (newTestCase && newTestCase._id) {
          track("eval_test_case_duplicated", {
            location: "evals_tab",
            suite_id: suiteId,
            original_test_case_id: testCaseId,
            new_test_case_id: newTestCase._id,
          });
        }

        // Navigate to the new duplicated test case
        if (newTestCase && newTestCase._id) {
          navigateAfterTestCaseMutation({
            type: "test-edit",
            suiteId,
            testId: newTestCase._id,
          });
        }

        return newTestCase;
      } catch (error) {
        console.error("Failed to duplicate test case:", error);
        toast.error(
          getBillingErrorMessage(error, "Failed to duplicate test case"),
        );
        return null;
      } finally {
        setDuplicatingTestCaseId(null);
      }
    },
    [
      duplicatingTestCaseId,
      mutations.duplicateTestCaseMutation,
      navigateAfterTestCaseMutation,
    ],
  );

  // Generate tests handler - calls API and creates test cases
  const handleGenerateTests = useCallback(
    async (
      suiteId: string,
      serverIds: string[],
      postOptions?: HandleGenerateEvalTestsOptions,
    ) => {
      if (isGeneratingTests) {
        if (postOptions?.stageCase)
          throw new Error("Generation is already running.");
        return;
      }
      clearEvalRunError();

      const environmentId = postOptions?.environmentId;
      const suiteServers = normalizeSuiteServerRefs(serverIds);
      if (!environmentId && suiteServers.length === 0) {
        if (postOptions?.stageCase)
          throw new Error(
            "Attach servers to this suite before generating cases.",
          );
        reportEvalRunError(
          "Server required",
          "Add at least one server to this suite before generating cases.",
        );
        return;
      }

      setIsGeneratingTests(true);

      try {
        const disconnected = environmentId
          ? []
          : suiteServers.filter((name) => !connectedServerNames?.has(name));
        if (disconnected.length > 0) {
          if (ensureServersReady != null) {
            const readiness = await ensureServersReady(suiteServers, { allowInteractiveOAuthFlow: true });
            if (hasUnavailableServers(readiness)) {
              if (postOptions?.stageCase)
                throw new Error(
                  formatEnsureServersReadyError(
                    readiness,
                    "generate test cases",
                    projectServers,
                  ),
                );
              reportEvalRunError(
                "Servers unavailable",
                formatEnsureServersReadyError(
                  readiness,
                  "generate test cases",
                  projectServers,
                ),
              );
              return;
            }
          } else {
            if (postOptions?.stageCase)
              throw new Error(
                "Connect the suite servers before generating cases.",
              );
            reportEvalRunError(
              "Servers not connected",
              formatMcpConnectServerPrompt(disconnected, {
                remoteServers: projectServers,
                kind: "suite",
              }),
            );
            return;
          }
        }

        // An environment's servers are resolved server-side, but the LOCAL
        // generate route reads them from this inspector's connection pool and
        // connects nothing itself — connect them first, as for a quick run.
        // Hosted routes connect them.
        if (
          environmentId &&
          projectId &&
          !isHostedMode() &&
          ensureServersReady != null
        ) {
          const blocked = await ensureLocalEnvironmentServers({
            convex,
            projectId,
            environmentIds: [environmentId],
            // Same connect options as the legacy branch above.
            ensureServersReady: (names) =>
              ensureServersReady(names, { allowInteractiveOAuthFlow: true }),
          });
          if (blocked) {
            const message = formatEnsureServersReadyError(
              blocked,
              "generate test cases",
              projectServers,
            );
            if (postOptions?.stageCase) throw new Error(message);
            reportEvalRunError("Couldn't generate cases", message);
            return;
          }
        }

        const outcome = await generateAndPersistEvalTests({
          convex,
          getAccessToken,
          projectId,
          suiteId,
          serverIds,
          createTestCase: (postOptions?.stageCase ??
            mutations.createTestCaseMutation) as (
            input: any,
          ) => Promise<unknown>,
          skipIfExistingCases: false,
          isDirectGuest,
          listExistingCases: () =>
            convex.query("testSuites:listTestCases" as any, {
              suiteId,
            }) as Promise<Array<Record<string, unknown>>>,
          ...(postOptions?.serverAttachment
            ? { serverAttachment: postOptions.serverAttachment }
            : {}),
          ...(postOptions?.generationOptions
            ? { generationOptions: postOptions.generationOptions }
            : {}),
          ...(environmentId ? { environmentId } : {}),
        });

        if (postOptions?.stageCase) {
          if (outcome.createdCount !== outcome.apiReturnedTests)
            throw new Error(
              "Some generated drafts could not be staged. Review the available drafts before trying again.",
            );
          return;
        }

        if (outcome.apiReturnedTests === 0) {
          track("eval_generate_tests_completed", {
            location: "evals_tab",
            suite_id: suiteId,
            generated_count: 0,
            api_returned_tests: 0,
            success: true,
          });
          toast.info("No test cases were generated");
          return;
        }

        const shouldAutoRun =
          postOptions?.runNewCasesAfterGenerate === true &&
          postOptions?.suite != null;

        if (outcome.createdCount > 0) {
          track("eval_tests_generated_from_sidebar", {
            location: "test_case_list_sidebar",
            suite_id: suiteId,
            generated_count: outcome.createdCount,
            auto_ran: Boolean(
              shouldAutoRun && outcome.createdTestCaseIds.length > 0,
            ),
          });
        }

        track("eval_generate_tests_completed", {
          location: "evals_tab",
          suite_id: suiteId,
          generated_count: outcome.createdCount,
          api_returned_tests: outcome.apiReturnedTests,
          auto_ran: Boolean(
            shouldAutoRun && outcome.createdTestCaseIds.length > 0,
          ),
          success: true,
        });

        if (
          shouldAutoRun &&
          outcome.createdTestCaseIds.length > 0 &&
          outcome.createdCount > 0
        ) {
          const suite = postOptions!.suite!;
          const allCases = (await getTestCasesForRerun(suiteId)) as EvalCase[];
          const byId = new Map<string, EvalCase>(
            allCases.map((c) => [c._id, c]),
          );
          const toRun: EvalCase[] = [];
          for (const id of outcome.createdTestCaseIds) {
            const c = byId.get(id);
            if (c) {
              toRun.push(c);
            }
          }
          for (const testCase of toRun) {
            await handleRunTestCase(suite, testCase, {
              location: "post_generate_suggested_cases",
              suppressCompletionToasts: true,
            });
          }
          if (toRun.length === 0) {
            toast.success(
              `Generated ${outcome.createdCount} test case${
                outcome.createdCount > 1 ? "s" : ""
              }. Open the list to run them when they appear.`,
            );
          } else if (toRun.length === 1) {
            toast.success("Generated 1 new case and ran it.");
          } else {
            toast.success(`Generated and ran ${toRun.length} new test cases.`);
          }
        } else if (outcome.createdCount > 0) {
          toast.success(
            `Generated ${outcome.createdCount} test case${
              outcome.createdCount > 1 ? "s" : ""
            }`,
          );
        }
      } catch (error) {
        if (postOptions?.stageCase) throw error;
        console.error("Failed to generate tests:", error);
        // Cap the raw message at 200 chars so PostHog event cardinality stays
        // bounded when backend errors include user input or random ids.
        const rawMessage =
          error instanceof Error ? error.message : String(error);
        track("eval_generate_tests_completed", {
          location: "evals_tab",
          suite_id: suiteId,
          generated_count: 0,
          success: false,
          error_name: error instanceof Error ? error.name : typeof error,
          error_message: rawMessage.slice(0, 200),
        });
        toast.error(
          getBillingErrorMessage(error, "Failed to generate test cases"),
        );
      } finally {
        setIsGeneratingTests(false);
      }
    },
    [
      isGeneratingTests,
      getAccessToken,
      convex,
      mutations.createTestCaseMutation,
      projectId,
      connectedServerNames,
      ensureServersReady,
      projectServers,
      isDirectGuest,
      getTestCasesForRerun,
      handleRunTestCase,
    ],
  );

  return {
    // Handlers
    handleRerun,
    handleRunTestCase,
    handleReplayRun,
    handleDelete,
    confirmDelete,
    handleDuplicateSuite,
    handleCancelRun,
    handleDeleteRun,
    directDeleteRun,
    confirmDeleteRun,
    handleCreateTestCase,
    handleDescribeTestCase,
    handleRecordTestCase,
    handleDeleteTestCase,
    directDeleteTestCase,
    confirmDeleteTestCase,
    handleDuplicateTestCase,
    handleGenerateTests,
    // States
    rerunningSuiteId,
    runningTestCaseId,
    replayingRunId,
    cancellingRunId,
    deletingSuiteId,
    suiteToDelete,
    suiteToDeleteHasUnsavedEdits,
    setSuiteToDelete,
    duplicatingSuiteId,
    deletingRunId,
    runToDelete,
    setRunToDelete,
    deletingTestCaseId,
    duplicatingTestCaseId,
    testCaseToDelete,
    setTestCaseToDelete,
    isGeneratingTests,
  };
}
