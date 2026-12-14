import { logLegacyEvalRequest } from "../../services/evals/legacy-eval-telemetry.js";
import {
  loadEvalRunAccountPlan,
  loadSuiteConnectionIdSets,
  openEvalAccountGroups,
} from "../../services/evals/suite-account-choices.js";
import type { ConnectionIdSets } from "../../utils/oauth-account-sets.js";
import {
  captureToolSnapshotForEvalAuthoring,
  requireConvexHttpUrl,
} from "../../services/evals/route-helpers.js";
import {
  mintCaseId,
  evalAuthoringDraftSchema,
  authoringDraftCheckReason,
  parseCreditRecovery,
  creditRecoveryOfIterations,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import {
  suiteJudgeSettingsSchema,
  caseJudgeSettingsSchema,
  judgeRubricSchema,
  codeEvaluatorsSchema,
  suiteGradingSchema,
  suiteScriptsSchema,
  suppressedSuiteStandardCheckIdsSchema,
} from "@mcpjam/sdk/contract";
/**
 * Public v1 eval surface: async suite runs + polling reads.
 *
 * POST creates the run (suite/case upsert + run record, all synchronous so
 * validation and quota errors surface as normal v1 errors), then DETACHES
 * execution and responds 202 with the runId. Agents poll the GET routes for
 * status, per-iteration results (tool calls, token usage, latency), and full
 * traces. Runs land in the same Convex tables the hosted UI Runs/Cases tabs
 * read, so a human can watch the run live while the agent polls.
 *
 * Reads are thin proxies over the same Convex queries the UI uses, called
 * with the request's Convex bearer (the caller's JWT, or the short-lived
 * delegated JWT minted for WorkOS API-key callers). Convex enforces
 * membership + the delegated org scope; the routes additionally cross-check
 * the resource's projectId against the path so a valid id from another
 * project reads as NOT_FOUND.
 */
import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { Context } from "hono";
import { z } from "zod";
import {
  toRunScoreIntegrity,
  toScoreProjection,
} from "./eval-score-projection.js";
import { toStageProjection } from "./eval-stage-projection.js";
import { toInfraErrorProjection } from "./eval-infra-error-projection.js";
import { toGoalJudgeResultProjection } from "./goal-judge-result-projection.js";
import {
  toFrictionSignalsProjection,
  toSuspectedConditionProjection,
} from "./eval-friction-projection.js";
import { toExecutionProjection } from "./eval-execution-projection.js";
import { toCodeGradingProjection } from "./eval-code-grading-projection.js";
import {
  accountSelectionsForRead,
  accountSelectionsForStorage,
  runAccountsSchema,
  toRunAccountsProjection,
} from "./eval-run-accounts.js";
import {
  buildEvalRunDecisionSummaryResponse,
  DECISION_SUMMARY_MAX_LIMIT,
  decisionSummaryPageIsComplete,
  parseDecisionSummaryLimit,
} from "./eval-decision-summary-projection.js";
import {
  toRunVerdictProjection,
  toSuiteVerdictPolicyDto,
} from "./eval-verdict-projection.js";
import {
  toRunCompareDto,
  type RunCompareBaseline,
} from "./eval-compare-projection.js";
import { isRequiredRole } from "@mcpjam/sdk/predicates";
import {
  parseResumeSelection,
  type RequestedModelSelection,
} from "@mcpjam/sdk";
import {
  ADVANCED_CONFIG_REASONING_EFFORT_MESSAGE,
  computedModelId,
  modelSelectionSchema,
  requestedModelSelectionSchema,
  requestedSelectionIfMatches,
  sameRequestedSelection,
  selectionModelMismatch,
  selectionOriginField,
} from "./model-selection-schema.js";

import { parseWithSchema, ErrorCode, WebRouteError } from "../web/errors.js";
import { upstreamRefusalRouteError } from "../../services/upstream-refusal.js";
import { upstreamRetryAfter } from "../../services/swarm-agent.js";
import {
  EVAL_VOCABULARY_HEADER,
  UNKNOWN_VOCABULARY_MESSAGE,
  hasUnknownVocabulary,
  normalizeCheckRolesForVocabulary,
  normalizeCheckRolesInOverrideForVocabulary,
  normalizeJudgeRoleForVocabulary,
  normalizeStepRolesForVocabulary,
  projectCheckRolesForVocabulary,
  projectRoleForVocabulary,
  projectStepRolesForVocabulary,
  vocabularyOf,
  addBothSpellingsIssues,
  type EvalVocabulary,
} from "./eval-vocabulary.js";
import {
  caseBodyShapeV2,
  countFieldNames,
  foldCaseBodyV2ToV1,
  foldSuiteSettingsV2ToV1,
  projectCaseDto,
  projectSuiteDetailDto,
  refineCaseBodyV2,
  refineSuiteSettingsV2,
  suiteSettingsShapeV2,
  type CountFieldNames,
} from "./eval-case-vocabulary-2.js";
import { createAuthorizedManager, callerContextFromHono } from "../web/auth.js";
import { rethrowMockSignInRunRefusal } from "./mock-sign-in-refusal.js";
import {
  readLaunchContext,
  type LaunchContext,
} from "../../utils/launch-context.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import {
  HOSTED_MODE,
  LOCAL_SERVER_ADDR,
  MCPJAM_HOSTED_ORIGIN,
  MCPJAM_PUBLIC_ORIGIN,
} from "../../config.js";
import { WEB_CALL_TIMEOUT_MS } from "../../config.js";
import { SCHEDULED_EVALS_WRITE_ENABLED } from "../../config.js";
import {
  deriveItemIdempotencyKey,
  deriveOperationIdempotencyKey,
  readAnyIdempotencyKey,
  readIdempotencyKey,
} from "../../utils/idempotency.js";
import {
  caseCreateSourceSchema,
  caseIntentSchema,
  caseIntentUpdateSchema,
  descriptionExperimentReportSchema,
  EVAL_VERDICT_POLICY_VERSION,
  evalRunRouteFactsSchema,
  evalRunServerFactsSchema,
  evalStageAnalyticsSchema,
  evalSuiteFileCaseImportSchema,
  evalExecutionBudgetsSchema,
  evalRunModeSchema,
  IMPORT_MAPPING_STATUSES,
  inputAnswersSchema,
  toolApprovalsSchema,
  isEvalVerdictPolicyV2,
  opaqueIdSchema,
  parseSuiteGatePolicyForAuthoring,
  PREDICATE_KINDS,
  suiteGatePolicySchema,
  suiteGateReportSchema,
} from "@mcpjam/sdk/contract";
import type {
  EvalRunRouteFacts,
  EvalRunServerFactsV1,
  EvalStageAnalyticsV1,
  SuiteGatePolicyV1,
  SuiteGateReportV1,
} from "@mcpjam/sdk/contract";
import { checkEvalHarnessStaticAdmission, harnessOfHostConfig } from "../../services/evals/harness-admission.js";
import { explainEvalHarnessRefusal } from "../../services/evals/explain-harness-refusal.js";
import { shouldUseLocalHarness } from "../../utils/harness/local/run-resources.js";
import { loadSuiteHostConfig } from "../../services/evals/compat-runtime.js";
import { rerunPreviewRefusal } from "../../services/evals/rerun-refusal.js";
import { resumeSourceNotFoundError } from "../../services/evals/resume-refusal.js";
import {
  applyHostConformanceKnobs,
  applyHostParamMirroring,
  conformanceKnobsFromMcpProfile,
  mirrorToolParamHeadersFromMcpProfile,
  xaaPolicyFromMcpProfile,
} from "../../utils/effective-auth.js";
import {
  buildHostConnectionPins,
  hostClientCapabilities,
} from "../../services/host-connection-pins.js";
import {
  isEvalIterationTerminalStatus,
  isEvalRunTerminalStatus,
} from "@mcpjam/sdk/contract";
import { detachPreparedEvalRun } from "../../services/evals/detached-run.js";
import {
  createEvalCasesInBatches,
  withMintedCaseIds,
  MAX_CASES_PER_BATCH,
  type CaseBatchFailedEntry,
  type EvalCaseBatchItem,
} from "../shared/eval-case-batch.js";
import {
  RunEvalsRequestSchema,
  passCriteriaSchema,
  prepareEvalRun,
  authorEvalSuite,
  createConvexClients,
  evalLaunchWritesSuite,
  readResumeSource,
  resolveServerIdsOrThrow,
  resumeKeyStartedRunId,
  type PreparedEvalRun,
  type RunEvalsRequest,
} from "../shared/evals.js";
import {
  resolveEnvironmentForLaunch,
  EVAL_LAUNCH_SERVER_SOURCE,
  translateEnvironmentResolveError,
  environmentServerIds,
  environmentServerNames,
  type ResolvedEnvironmentForLaunch,
} from "../../services/environments/resolve.js";
import { casePredicatesSchema } from "@/shared/eval-matching";
import {
  matchOptionsInputSchema,
  mergeMatchOptions,
  toInternalMatchOptions,
  toPublicMatchOptions,
  type MatchOptionsInput,
} from "./eval-match-options.js";
import {
  stepsSchema,
  normalizeSteps,
  isModelFree,
  deriveQuery,
  isPromptStep,
  isToolCallStep,
  isAssertStep,
  isWidgetAssertion,
  promptTurnsToSteps,
  probeConfigToToolCallStep,
  type TestStep,
} from "@/shared/steps";
import type { TestCaseType, ProbeConfig } from "@/shared/probe-config";
import type { PromptTurn } from "@/shared/steps";
import {
  assembleStepResults,
  type EvalStepReplay,
} from "@/shared/eval-step-replay";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import {
  measureTraceBytes,
  recordEvalIterationRead,
} from "../../services/eval-trace-access-audit.js";
import { logger } from "../../utils/logger.js";
import { v1Error, v1PageJson, v1Resource } from "./envelope.js";
import {
  assertSuiteWritableViaApi,
  declaredSuiteIdOf,
  fileSyncArg,
  fileSyncBodyShape,
  isCiOwnedSuiteDoc,
} from "./ci-owned-suite.js";
import {
  translateConvexWriteError as translateConvexError,
  translateImportIneligibleError,
} from "./convex-errors.js";
import {
  ConvexHttpStatusError,
  classifyConvexReadError,
  translateConvexReadError,
  translateConvexStatusError,
} from "./convex-read-errors.js";
import { createConvexClient } from "./convex-client.js";
import {
  looksLikeConvexId,
  requireConvexIdParam,
  requireConvexIdShape,
} from "./convex-id-param.js";
import { redactForLog } from "./redact-log-message.js";
import {
  publicArtifactLink,
  withPublicTraceArtifactLinks,
} from "./artifact-links.js";
import { loadInsightsEnvelope } from "./insights-envelope-load.js";
import { readJsonObjectBody } from "./adapter.js";
import {
  getCanonicalModelId,
  SUPPORTED_MODELS,
  type ModelDefinition,
} from "@/shared/types";
import { classifyModelIdProvider } from "@/shared/model-provider";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import { iterationFinishedAt } from "@/shared/eval-iteration-times";
import {
  failsOnToolError,
  withFailOnToolError,
} from "@/shared/tool-error-policy";
import {
  judgeModelIdInputSchema,
  judgeModelIdSchema,
  judgeRunOverride,
} from "./judge-model-id.js";
import {
  canonicalTargetModelEntry,
  canonicalTargetModelId,
  isUnmappedHostedTarget,
} from "./target-model-id.js";
import {
  hostedCatalogModelDefinitions,
  isHostedCatalogModel,
} from "../../services/hosted-model-catalog.js";
import { serviceCredentialHeaders } from "../../services/service-credential.js";

let modelLookupCache: {
  hosted: ModelDefinition[];
  rows: ModelDefinition[];
} | null = null;

/**
 * BYOK statics, then the hosted catalog (hosted display rows were removed from
 * SUPPORTED_MODELS, so provider derivation and suggestions read both). The
 * hosted part is the checked-in snapshot with the live catalog service's ids
 * after it, so a model the backend added since the snapshot is known here too.
 * Statics stay first: a `find` keeps preferring them.
 */
function modelLookup(): ModelDefinition[] {
  const hosted = hostedCatalogModelDefinitions();
  if (modelLookupCache?.hosted !== hosted) {
    modelLookupCache = { hosted, rows: [...SUPPORTED_MODELS, ...hosted] };
  }
  return modelLookupCache.rows;
}

const evals = new Hono();

/**
 * Negotiate the eval vocabulary ONCE, for every route on this app.
 *
 * Here rather than in each handler for three reasons: an unrecognised value is
 * refused before a handler can act on a body it misread; `Vary` lands on every
 * response including the error ones, so a cache keyed on the wrong axis cannot
 * serve one client another client's spelling; and the field-spelling waves
 * extend this one middleware instead of adding a second header reader.
 */
evals.use("*", async (c, next) => {
  // FIRST, before the refusal below can return. `vocabularyOf` is the only
  // thing that appends `Vary`, so running it after the early return left the
  // 400 without one — and a cache holding an un-`Vary`d error replays it to
  // the next caller on that URL, including one who sent a header we accept.
  // An error response is exactly the one you least want served to somebody
  // else's request. The value itself is re-read per handler through
  // `vocabularyOf`, which is cheap and keeps the handlers explicit about the
  // fact that they project.
  vocabularyOf(c);
  if (hasUnknownVocabulary(c)) {
    return v1Error(c, ErrorCode.VALIDATION_ERROR, UNKNOWN_VOCABULARY_MESSAGE, {
      header: EVAL_VOCABULARY_HEADER,
      supported: ["1", "2"],
    });
  }
  await next();
});

// ── Public authoring contract: TestStep[] ↔ internal case fields ──────
//
// The public eval surface authors cases as an ordered `steps` array
// (`TestStep[]` — see shared/steps.ts). The shared run/author pipeline now
// executes from `steps`; the older per-case fields (`query` /
// `expectedToolCalls`) remain as denormalized compatibility/display fields.
// These routes preserve `steps` and project those display fields from the same
// source so both contracts stay in sync.

/** One turn projected from the steps array: a prompt + its following asserts. */
type InternalExpectedToolCall = {
  toolName: string;
  arguments: Record<string, unknown>;
};

/** Collect the `toolCalledWith` predicate asserts that follow a prompt. */
function expectedCallsFromAsserts(
  steps: TestStep[],
): InternalExpectedToolCall[] {
  const out: InternalExpectedToolCall[] = [];
  for (const step of steps) {
    if (!isAssertStep(step)) continue;
    const a = step.assertion;
    if (isWidgetAssertion(a)) continue;
    if (a.type === "toolCalledWith") {
      out.push({ toolName: a.toolName, arguments: a.args.args ?? {} });
    }
  }
  return out;
}

/**
 * Internal display fields derived from a public `steps` array. `caseType` /
 * `probeConfig` are route-local classifiers used to detect model-free
 * render-check cases; the original `steps` array remains the persisted/run
 * source of truth.
 */
type InternalCaseFields = {
  query: string;
  expectedToolCalls?: InternalExpectedToolCall[];
  caseType?: TestCaseType;
  probeConfig?: {
    serverId?: string;
    serverName: string;
    toolName: string;
    arguments: Record<string, unknown>;
    renderTimeoutMs?: number;
  };
};

/**
 * Project a public `steps` array onto legacy display/compat fields.
 */
function stepsToInternalCaseFields(steps: TestStep[]): InternalCaseFields {
  const promptSteps = steps.filter(isPromptStep);
  const toolCallSteps = steps.filter(isToolCallStep);

  // Model-free render-check: a single deterministic toolCall, no prompt.
  if (promptSteps.length === 0 && toolCallSteps.length === 1) {
    const call = toolCallSteps[0]!;
    return {
      query: "",
      caseType: "widget_probe",
      probeConfig: {
        ...(call.serverId ? { serverId: call.serverId } : {}),
        serverName: call.serverName,
        toolName: call.toolName,
        arguments: call.arguments,
        ...(call.renderTimeoutMs !== undefined
          ? { renderTimeoutMs: call.renderTimeoutMs }
          : {}),
      },
    };
  }

  // Prompt case. Group steps into turns by `prompt`; each turn's expected
  // tool calls are the `toolCalledWith` asserts that follow it.
  const turns: Array<{ prompt: string; asserts: TestStep[] }> = [];
  let current: { prompt: string; asserts: TestStep[] } | undefined;
  for (const step of steps) {
    if (isPromptStep(step)) {
      current = { prompt: step.prompt, asserts: [] };
      turns.push(current);
    } else if (current) {
      current.asserts.push(step);
    }
  }

  if (turns.length <= 1) {
    const only = turns[0];
    return {
      query: only?.prompt ?? deriveQuery(steps),
      expectedToolCalls: expectedCallsFromAsserts(steps),
    };
  }

  return {
    query: turns[0]!.prompt,
    expectedToolCalls: [],
  };
}

function withImplicitRenderAssertForSingleToolCall(
  steps: TestStep[],
): TestStep[] {
  const normalized = normalizeSteps(steps);
  if (normalized.length !== 1 || !isToolCallStep(normalized[0]!)) {
    return normalized;
  }
  const call = normalized[0]!;
  if (call.approval === "deny") return normalized;
  return [
    call,
    {
      id: `${call.id}-rendered`,
      kind: "assert",
      assertion: { type: "widgetRendered", toolName: call.toolName },
    },
  ];
}

// ── Request schema ───────────────────────────────────────────────────

const MAX_V1_TESTS = 100;

/**
 * The PUBLIC case-authoring names, accepted on both inline-test items as
 * aliases for the legacy names those items are written in.
 *
 * Both items used to be bare `z.object`s, and a bare object STRIPS unknown
 * keys silently. Their vocabulary is the legacy one (`runs`,
 * `isNegativeTest`, `predicates`) while every other case-authoring route on
 * this file speaks the public one (`iterations`, `isNegative`, `checks`) —
 * the same names a caller reads back on a GET. The two sets are disjoint, so
 * a caller who wrote down what the API returned lost ALL of it on a 201.
 *
 * The worst of those is not a dropped field. `isNegative` is what makes a
 * case pass when a tool is NOT called, so dropping it stores the case with
 * the opposite meaning — a 201 for a suite that asserts the reverse of what
 * was sent. That is why the items are `.strict()` now: an unknown key is a
 * 400, never a silent inversion.
 */
const inlineTestAliasShape = {
  /** Alias for `isNegativeTest`. */
  isNegative: z.boolean().optional(),
  /** Alias for `runs`. */
  iterations: z.number().int().min(1).max(10).optional(),
  /** Alias for `predicates`. */
  checks: casePredicatesSchema.optional(),
} as const;

/**
 * Public case fields this surface accepts only to REJECT with a useful
 * message.
 *
 * None of them has anywhere to land here: the inline-test contract
 * (`RunEvalsRequestSchema.shape.tests`) and `authorEvalSuite` carry no
 * `repetitions`, `passThreshold` or `kind`, so accepting one would put the
 * silent drop back. Declared rather than left to `.strict()` because
 * `Unrecognized key: "passThreshold"` does not tell a caller where the field
 * DOES work, and being sent to the wrong route is exactly how this body got
 * written in the first place.
 */
const inlineTestUnsupportedShape = {
  repetitions: z.number().optional(),
  passThreshold: z.number().optional(),
  kind: z.enum(["capability", "regression"]).optional(),
} as const;

/** Public name → the legacy name it aliases, for the both-spellings check. */
const INLINE_TEST_ALIASES = [
  ["isNegative", "isNegativeTest"],
  ["iterations", "runs"],
  ["checks", "predicates"],
] as const;

/**
 * Reject a body that spells one field twice, and one that sends a per-case
 * policy field this surface cannot author.
 *
 * Sending both spellings is refused rather than resolved by precedence:
 * `{ runs: 3, iterations: 5 }` is a caller who believes both landed, and
 * picking one silently is the same class of bug as stripping it.
 */
function refineInlineTest(
  test: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  addBothSpellingsIssues(test, ctx, INLINE_TEST_ALIASES);
  for (const name of Object.keys(inlineTestUnsupportedShape)) {
    if (test[name] !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: [name],
        message: `${name} cannot be set on an inline test. Author the case through POST /v1/projects/{projectId}/eval-suites/{suiteId}/cases, which persists it.`,
      });
    }
  }
}

/**
 * Fold the public names onto the legacy ones the normalizers below read.
 *
 * {@link refineInlineTest} has already rejected a body carrying both
 * spellings of a field, so `??` is a total resolution rather than a silent
 * precedence rule.
 */
function foldInlineTestAliases<
  T extends {
    runs?: number;
    isNegativeTest?: boolean;
    predicates?: z.infer<typeof casePredicatesSchema>;
    iterations?: number;
    isNegative?: boolean;
    checks?: z.infer<typeof casePredicatesSchema>;
  },
>(test: T): T {
  return {
    ...test,
    runs: test.iterations ?? test.runs,
    isNegativeTest: test.isNegative ?? test.isNegativeTest,
    predicates: test.checks ?? test.predicates,
  };
}

// Public inline-test shape for run-create. The case body is the `steps`
// contract (`TestStep[]`); model/provider/runs are required (no suite-level
// defaults exist on the run path). `stepsToInternalCaseFields` projects each
// case onto the internal run-schema fields before `prepareEvalRun`.
const publicInlineTestSchema = z
  .strictObject({
    title: z.string().min(1),
    steps: stepsSchema.min(1),
    // Required here — unlike the suite-create item — because a run has no
    // suite-level default to fall back to. `iterations` may be sent instead.
    runs: z.number().int().positive().max(10).optional(),
    model: z.string().min(1),
    provider: z.string().min(1),
    expectedOutput: z.string().optional(),
    isNegativeTest: z.boolean().optional(),
    scenario: z.string().optional(),
    // Analytics-only label frozen into the authored case/run snapshot. `null`
    // is not meaningful on an inline create, so this uses the stored form.
    intent: caseIntentSchema.optional(),
    advancedConfig: z
      .object({
        system: z.string().optional(),
        temperature: z.number().optional(),
        toolChoice: z.any().optional(),
        // Retired claim: nothing ever applied it (the runner reads only
        // `temperature`), so accepting it stored a promise. Refused loudly.
        reasoningEffort: z
          .never({ error: ADVANCED_CONFIG_REASONING_EFFORT_MESSAGE })
          .optional(),
      })
      .passthrough()
      .optional(),
    matchOptions: matchOptionsInputSchema.optional(),
    predicates: casePredicatesSchema.optional(),
    suppressedSuiteStandardCheckIds:
      suppressedSuiteStandardCheckIdsSchema.optional(),
    ...inlineTestAliasShape,
    ...inlineTestUnsupportedShape,
  })
  .superRefine((test, ctx) => {
    refineInlineTest(test, ctx);
    // `runs` stayed required in spirit: exactly one of the two spellings has
    // to be present, because there is no suite default on the run path.
    if (test.runs === undefined && test.iterations === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["runs"],
        message:
          "Provide runs (or iterations) — an inline test on a run has no suite default to inherit.",
      });
    }
  });
type PublicInlineTest = z.infer<typeof publicInlineTestSchema>;

/** Project a public inline test (`steps`) onto the internal run-schema test. */
function publicInlineTestToRunTest(
  input: PublicInlineTest,
  vocabulary: EvalVocabulary,
): RunEvalsRequest["tests"][number] {
  const test = foldInlineTestAliases(input);
  const derived = stepsToInternalCaseFields(test.steps as TestStep[]);
  return {
    title: test.title,
    // Spread: the normalizer returns `readonly T[]` (it hands back the input
    // uncopied when no role moved) and this shape wants a mutable array.
    steps: [
      ...normalizeStepRolesForVocabulary(
        withImplicitRenderAssertForSingleToolCall(test.steps as TestStep[]),
        vocabulary,
        "tests[].steps",
      )!,
    ],
    query: derived.query,
    // Non-null by the schema refinement: one of `runs` / `iterations` is set.
    runs: test.runs!,
    model: test.model,
    provider: test.provider,
    expectedToolCalls: derived.expectedToolCalls ?? [],
    ...(test.expectedOutput !== undefined
      ? { expectedOutput: test.expectedOutput }
      : {}),
    ...(test.isNegativeTest !== undefined
      ? { isNegativeTest: test.isNegativeTest }
      : {}),
    ...(test.scenario !== undefined ? { scenario: test.scenario } : {}),
    ...(test.intent !== undefined ? { intent: test.intent } : {}),
    ...(test.advancedConfig !== undefined
      ? { advancedConfig: test.advancedConfig }
      : {}),
    ...(test.matchOptions !== undefined
      ? { matchOptions: toInternalMatchOptions(test.matchOptions) }
      : {}),
    ...(test.predicates !== undefined
      ? {
          predicates: normalizeCheckRolesInOverrideForVocabulary(
            test.predicates,
            vocabulary,
            "tests[].predicates",
          ),
        }
      : {}),
    ...(test.suppressedSuiteStandardCheckIds !== undefined
      ? {
          suppressedSuiteStandardCheckIds: test.suppressedSuiteStandardCheckIds,
        }
      : {}),
  };
}

// Public shape: the web RunEvalsRequestSchema minus hosted-app plumbing the
// public surface must not accept (`convexAuthToken` comes from the bearer;
// scenario/access/storage fields are hosted-client concerns) and minus the
// internal-contract `tests` (replaced by the public `steps`-based shape).
const createEvalRunSchema = RunEvalsRequestSchema.omit({
  convexAuthToken: true,
  scenarioId: true,
  accessVersion: true,
  storageServerIds: true,
  tests: true,
})
  .extend({
    // Inline tests are optional on the public surface: a bare `suiteId`
    // rerun is the simplest possible call.
    tests: z.array(publicInlineTestSchema).max(MAX_V1_TESTS).default([]),
    accounts: runAccountsSchema.optional(),
    hosts: z
      .array(
        z.object({
          host: z.string().min(1),
          servers: z.array(z.string().min(1)).optional(),
        }),
      )
      .optional(),
    // Optional on reruns: when omitted with a `suiteId`, the route derives
    // the suite's saved server selection (the set the run snapshot will
    // reference) via `testSuites:getSuiteRunServerSelection`, so the
    // manager connects exactly what the run needs.
    serverIds: RunEvalsRequestSchema.shape.serverIds.optional(),
    // The PUBLIC match-option vocabulary (`any|in-order|exact`,
    // `extraToolCalls`, `arguments`) alongside the internal one this route
    // already accepted. A union rather than a replacement, because the
    // internal shape is what existing callers send and the two enums are
    // disjoint — a body can only satisfy one. Normalized to the internal shape
    // before `prepareEvalRun`, so nothing downstream learns there were two.
    matchOptionsOverride: matchOptionsInputSchema.optional(),
  })
  // STRICT on the object, before the refinements: ZodEffects has no `.strict()`.
  // An unknown key is a 400, not a silently-dropped field on a spend route.
  .strict()
  .refine((body) => body.suiteId || (body.tests?.length ?? 0) > 0, {
    message: "Provide suiteId (rerun) and/or inline tests",
  })
  .refine((body) => !body.hosts || !body.suiteId, {
    message:
      "hosts is only supported when creating an inline suite; update an existing suite's hosts first.",
  })
  // An environment is only launchable through a suite that has it ATTACHED
  // (`suite.environmentIds`), and the backend rejects an unattached one. Without
  // this the schema would admit `environmentId` alone, and the rejection would
  // land AFTER inline suite/case authoring — a partial write for a request that
  // was never satisfiable. Requiring `suiteId` up front lets the handler check
  // attachment before it authors or connects anything.
  .refine((body) => !body.environmentId || Boolean(body.suiteId), {
    message:
      "suiteId is required with environmentId — an environment runs through a suite that has it attached (set the suite's environments first).",
  })
  // Mutually exclusive, and rejected rather than silently resolved one way:
  // an environment supplies a CLOSED server set, so honoring `serverIds` too
  // would make the connected servers disagree with the environment snapshot the
  // run is stamped with. The same guard lives in the SDK ops' execute bodies —
  // the CLI calls those directly and never parses this schema.
  .refine(
    (body) => !body.environmentId || (body.serverIds?.length ?? 0) === 0,
    {
      message:
        "environmentId and serverIds are mutually exclusive — an environment supplies its own closed server set.",
    },
  )
  // An environment supplies its own closed server set, so it satisfies this
  // requirement the same way a suite's saved selection does — an environment
  // run legitimately sends zero serverIds.
  .refine(
    (body) =>
      body.suiteId || body.environmentId || (body.serverIds?.length ?? 0) > 0,
    {
      message:
        "serverIds are required when creating a new suite without an environment",
    },
  );

// ── Author-only suite-create schema ──────────────────────────────────

// Ergonomic body for author-only suite creation. NOT `RunEvalsRequestSchema`:
// per-test `runs`/`model`/`provider` are optional here and filled from
// suite-level defaults by `normalizeCreateTestsToRunTests` before the strict
// run schema validates them. The case body is the public `steps` contract
// (`TestStep[]`), projected to the internal case fields by that normalizer.
const createEvalSuiteSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().optional(),
  serverIds: z.array(z.string()).min(1),
  serverNames: z.array(z.string()).optional(),
  // Client (host) attachments, same shape PATCH accepts. Without this the
  // API-authored suite had no way to say which client it runs as, so every
  // CLI/MCP/SDK-created suite read back with an empty Client — and
  // `run_eval_suite`'s host selector, which only accepts an ATTACHED host,
  // had nothing to select.
  hosts: z
    .array(
      z.object({
        host: z.string().min(1),
        servers: z.array(z.string().min(1)).optional(),
      }),
    )
    .optional(),
  model: z.string().min(1),
  provider: z.string().optional(),
  passCriteria: passCriteriaSchema.optional(),
  // Accepted for forward-compat; the current Convex suite/case mutations do
  // not persist tags, so this is a no-op today (documented as such).
  tags: z.array(z.string()).optional(),
  // STRICT, like the object around it. As a bare `z.object` this item silently
  // stripped every key it did not name — and the names it does not name are
  // exactly the public ones a caller reads back on a GET. See
  // {@link inlineTestAliasShape} for what that cost.
  tests: z
    .array(
      z
        .strictObject({
          title: z.string().min(1),
          // The unified test-step model. The first `prompt` step is the case
          // query; `toolCalledWith` asserts are the expected tool calls; a
          // single model-free `toolCall` step is a render-check.
          steps: stepsSchema.min(1),
          inputAnswers: inputAnswersSchema.optional(),
          toolApprovals: toolApprovalsSchema.optional(),
          runs: z.number().int().min(1).max(10).optional(),
          model: z.string().optional(),
          provider: z.string().optional(),
          expectedOutput: z.string().optional(),
          isNegativeTest: z.boolean().optional(),
          scenario: z.string().optional(),
          intent: caseIntentSchema.optional(),
          failOnToolError: z.boolean().optional(),
          advancedConfig: z
            .object({
              system: z.string().optional(),
              temperature: z.number().optional(),
              toolChoice: z.any().optional(),
              reasoningEffort: z
                .never({ error: ADVANCED_CONFIG_REASONING_EFFORT_MESSAGE })
                .optional(),
            })
            .passthrough()
            .optional(),
          matchOptions: matchOptionsInputSchema.optional(),
          predicates: casePredicatesSchema.optional(),
          suppressedSuiteStandardCheckIds:
            suppressedSuiteStandardCheckIdsSchema.optional(),
          // Create only: carried past the run schema by index (see the route).
          source: caseCreateSourceSchema.optional(),
          ...inlineTestAliasShape,
          ...inlineTestUnsupportedShape,
        })
        .superRefine(refineInlineTest),
    )
    .min(1)
    .max(MAX_V1_TESTS),
});

type CreateEvalSuiteBody = z.infer<typeof createEvalSuiteSchema>;

const SOURCE_HASH_PATTERN = /^[a-f0-9]{64}$/;

const evalSuiteFileProvenanceWireSchema = z
  .object({
    sourceHash: z.string().min(1),
    sourceFormat: z.string().min(1),
    sourceFormatVersion: z.string().min(1).optional(),
    converter: z.string().min(1).optional(),
    converterVersion: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    discoverySnapshotHash: z.string().min(1).optional(),
    reportHash: z.string().min(1),
    importedAt: z.string().optional(),
  })
  .strict();

/**
 * Body for `POST /eval-suites/from-file`: resolve or create a file-owned
 * suite by declared id. The inspector parses the suite file; this is the
 * declared identity + provenance + hosted settings, not the raw file.
 */
const syncFileOwnedSuiteSchema = z
  .object({
    judge: suiteJudgeSettingsSchema
      .safeExtend({ model: judgeModelIdSchema.optional() })
      .nullable()
      .optional(),
    // EFTW-90: `null` clears, as for `judge`.
    codeEvaluators: codeEvaluatorsSchema.nullable().optional(),
    scripts: suiteScriptsSchema.nullable().optional(),
    grading: suiteGradingSchema.nullable().optional(),
    declaredSuiteId: opaqueIdSchema,
    name: z.string().trim().min(1).max(200),
    description: z.string().optional(),
    sourceHash: z
      .string()
      .regex(
        SOURCE_HASH_PATTERN,
        "sourceHash must be a 64-character lowercase SHA-256 hex digest",
      ),
    provenance: evalSuiteFileProvenanceWireSchema.optional(),
    environment: z
      .object({
        servers: z.array(z.string()).optional(),
        serverBindings: z
          .array(
            z.object({
              serverName: z.string(),
              projectServerId: z.string().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
    defaultConfig: z
      .object({
        // A suite file's `defaults.model`, in the file's vocabulary.
        modelId: z.string().overwrite(canonicalTargetModelId),
        systemPrompt: z.string().optional(),
        temperature: z.number().optional(),
      })
      .optional(),
    verdictPolicyVersion: z.literal(2).optional(),
    verdictPolicyDefaults: z
      .object({
        repetitions: z.number().int().min(1).max(100),
        passThreshold: z.number().min(0).max(1),
        validity: z
          .object({
            // `min(1)`, like the SDK contract and the backend validator: a floor
            // of zero eligible trials is not a validity rule, and the backend
            // refuses it after the file has already been accepted here.
            minEligibleTrials: z.number().int().min(1).optional(),
            minCompletionRate: z.number().min(0).max(1).optional(),
            maxEvaluatorErrorRate: z.number().min(0).max(1).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    minIterations: z.number().int().min(1).max(10).optional(),
    defaultPassCriteria: passCriteriaSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const hasVersion = body.verdictPolicyVersion !== undefined;
    const hasDefaults = body.verdictPolicyDefaults !== undefined;
    if (hasVersion !== hasDefaults) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasVersion ? "verdictPolicyDefaults" : "verdictPolicyVersion"],
        message:
          "verdictPolicyVersion and verdictPolicyDefaults must be supplied together.",
      });
    }
  });

/**
 * Expand the ergonomic authoring tests into the full
 * `RunEvalsRequestSchema.shape.tests` element shape: fill `runs`, resolve
 * model/provider from suite defaults (deriving provider from a `provider/model`
 * id when neither is given), preserve each case's public `steps` array, and
 * project denormalized `query` / `expectedToolCalls` display fields from it.
 */
function normalizeCreateTestsToRunTests(
  tests: CreateEvalSuiteBody["tests"],
  suite: { model: string; provider?: string },
  vocabulary: EvalVocabulary,
): RunEvalsRequest["tests"] {
  return tests.map((input) => {
    const test = foldInlineTestAliases(input);
    const runs = test.runs ?? 1;
    // Trimmed — and rejected when blank — for the same reason as
    // `toPersistedModelEntry`: this id is what gets stored on the case and
    // handed to the provider, and an explicit `provider` would otherwise carry
    // a blank model past validation.
    const target = canonicalTargetModelEntry({
      model: test.model ?? suite.model,
      provider: test.provider ?? suite.provider,
    });
    const model = requireNonBlankModelId(target.model);
    // The CANONICAL resolver, not a prefix split. Splitting derived
    // "meta-llama" and "mistralai" as providers (they are aliases for `meta`
    // and `mistral`) and refused every `custom:<slug>:<model>` id outright,
    // because it has no slash. It is total for a non-blank id, so there is no
    // "couldn't derive it" case left to raise here.
    const provider = deriveProvider(model, target.provider);
    const derived = stepsToInternalCaseFields(test.steps as TestStep[]);
    return {
      title: test.title,
      steps: [
        ...normalizeStepRolesForVocabulary(
          withImplicitRenderAssertForSingleToolCall(test.steps as TestStep[]),
          vocabulary,
          "tests[].steps",
        )!,
      ],
      query: derived.query,
      runs,
      model,
      provider,
      ...(test.inputAnswers !== undefined ? { inputAnswers: test.inputAnswers } : {}),
      ...(test.toolApprovals !== undefined ? { toolApprovals: test.toolApprovals } : {}),
      expectedToolCalls: derived.expectedToolCalls ?? [],
      ...(test.expectedOutput !== undefined
        ? { expectedOutput: test.expectedOutput }
        : {}),
      ...(test.isNegativeTest !== undefined
        ? { isNegativeTest: test.isNegativeTest }
        : {}),
      ...(test.scenario !== undefined ? { scenario: test.scenario } : {}),
      ...(test.intent !== undefined ? { intent: test.intent } : {}),
      ...advancedConfigWithToolErrorSetting(
        test.advancedConfig,
        test.failOnToolError,
      ),
      ...(test.matchOptions !== undefined
        ? { matchOptions: toInternalMatchOptions(test.matchOptions) }
        : {}),
      ...(test.predicates !== undefined
        ? {
            predicates: normalizeCheckRolesInOverrideForVocabulary(
              test.predicates,
              vocabulary,
              "tests[].predicates",
            ),
          }
        : {}),
      ...(test.suppressedSuiteStandardCheckIds !== undefined
        ? {
            suppressedSuiteStandardCheckIds:
              test.suppressedSuiteStandardCheckIds,
          }
        : {}),
    };
  });
}

/**
 * A suite-create item's `advancedConfig` with its top-level `failOnToolError`
 * applied, which wins over the same key inside `advancedConfig`.
 */
function advancedConfigWithToolErrorSetting(
  advancedConfig: Record<string, unknown> | undefined,
  failOnToolError: boolean | undefined,
): { advancedConfig?: Record<string, unknown> } {
  const next =
    failOnToolError === undefined
      ? advancedConfig
      : withFailOnToolError(advancedConfig, failOnToolError);
  return next !== undefined ? { advancedConfig: next } : {};
}

// ── Model validation ─────────────────────────────────────────────────

/**
 * Providers whose model namespace we cannot enumerate (local/self-hosted
 * runtimes). Tests targeting them skip catalog validation entirely.
 */
const OPEN_MODEL_PROVIDERS = new Set(["custom", "ollama"]);

/**
 * Reject inline tests whose model can never execute BEFORE creating the run.
 * Without this, an unknown model id (e.g. a raw Anthropic API id like
 * "claude-sonnet-4-6" instead of the catalog's hosted
 * "anthropic/claude-haiku-4.5") is accepted with a 202, and the run
 * "completes" as failed with zero tokens and an opaque stream error — the
 * caller has no signal that the request itself was wrong.
 *
 * A test is admitted when any of these hold:
 *  - it resolves to an MCPJam-provided (hosted) model — runs on org credits;
 *  - the caller supplied a `modelApiKeys` entry for its provider — BYOK, the
 *    provider validates the id itself;
 *  - its provider's namespace is open (custom/ollama) — not enumerable;
 *  - the id is in the shared catalog — org-level BYOK keys may cover it
 *    (the runner resolves those; we can't see them at create time).
 * Everything else is a VALIDATION_ERROR naming the test and suggesting the
 * hosted ids for that provider.
 */
export function assertInlineTestModelsValid(
  tests: ReadonlyArray<{ title: string; model: string; provider: string }>,
  modelApiKeys: Record<string, string> | undefined,
): void {
  for (const test of tests) {
    const provider = test.provider.trim().toLowerCase();
    if (OPEN_MODEL_PROVIDERS.has(provider)) continue;
    const canonical = getCanonicalModelId(test.model, test.provider);
    if (isHostedCatalogModel(canonical, test.provider)) continue;
    if (modelApiKeys?.[test.provider] ?? modelApiKeys?.[provider]) continue;
    if (modelLookup().some((model) => String(model.id) === canonical)) {
      continue;
    }

    const hostedIds = modelLookup()
      .filter(
        (m) =>
          String(m.provider).toLowerCase() === provider &&
          isHostedCatalogModel(String(m.id), m.provider),
      )
      .map((m) => String(m.id));
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Unknown model "${test.model}" (provider "${test.provider}") in test "${test.title}". ` +
        `Use a hosted model id, or pass modelApiKeys["${test.provider}"] to bring your own key.`,
      {
        model: test.model,
        provider: test.provider,
        ...(hostedIds.length > 0 ? { hostedModels: hostedIds } : {}),
      },
    );
  }
}

// ── Concurrency gate ─────────────────────────────────────────────────

// Per-org cap on detached runs in THIS process. Railway runs a single
// Inspector instance today; if that changes this becomes per-instance,
// which is acceptable (the backend run/iteration quotas remain global).
//
// Exported for tests. A malformed env value (`Number("bad")` → NaN) must
// fall back to the default rather than disabling the gate: every `>=`
// comparison against NaN is false, which would admit unlimited runs.
export function parseMaxConcurrentRuns(raw: string | undefined): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 2;
}
const MAX_CONCURRENT_RUNS = parseMaxConcurrentRuns(
  process.env.V1_MAX_CONCURRENT_EVAL_RUNS,
);
const activeRunsByOrg = new Map<string, number>();

function orgConcurrencyKey(c: any): string {
  const orgOrUser = c.get("mcpjamOrganizationId") ?? c.get("workosUserId");
  if (orgOrUser) {
    return orgOrUser;
  }
  // Only the API-key middleware sets WorkOS/org context; JWT callers would
  // otherwise all share one "anonymous" bucket. Key them by a digest of the
  // bearer instead — per-caller, without holding the raw token in the map.
  const authHeader = c.req.header("authorization");
  return authHeader
    ? createHash("sha256").update(authHeader).digest("hex")
    : "anonymous";
}

function tryAcquireRunSlot(key: string): boolean {
  const active = activeRunsByOrg.get(key) ?? 0;
  if (active >= MAX_CONCURRENT_RUNS) {
    return false;
  }
  activeRunsByOrg.set(key, active + 1);
  return true;
}

function releaseRunSlot(key: string): void {
  const active = activeRunsByOrg.get(key) ?? 0;
  if (active <= 1) {
    activeRunsByOrg.delete(key);
  } else {
    activeRunsByOrg.set(key, active - 1);
  }
}

/**
 * ONE slot for a whole fan-out, refcounted across its sibling runs.
 *
 * A grouped launch is one intent, so it costs one slot. Charging N would make
 * a 3-target fan-out unlaunchable under the default cap of 2; charging ZERO
 * would let a caller run unbounded work by wrapping it in a group. The slot is
 * held until the LAST sibling settles, so a group can never release it while it
 * still has runs in flight.
 *
 * `remaining` starts at the target count and every target decrements it EXACTLY
 * ONCE, through one of two paths: a target that reaches background execution
 * decrements in its `.finally`; a target whose launch throws before that never
 * gets a `.finally`, so the launch loop's catch decrements for it. Missing the
 * second path is how an all-failed group leaks its slot and bricks the
 * organization's quota until the process restarts.
 */
interface RunGroupSlot {
  key: string;
  remaining: number;
  released: boolean;
}

function tryAcquireRunGroupSlot(
  key: string,
  targetCount: number,
): RunGroupSlot | null {
  if (!tryAcquireRunSlot(key)) return null;
  return { key, remaining: targetCount, released: false };
}

/** Drop one reference; release the org slot when the last one goes. */
function releaseRunGroupSlotRef(slot: RunGroupSlot): void {
  if (slot.released) return;
  slot.remaining -= 1;
  if (slot.remaining > 0) return;
  slot.released = true;
  releaseRunSlot(slot.key);
}

/**
 * Upper bound on a single fan-out. Deliberately the same number as a suite's
 * environment cap: the attachments ARE the targets, so a larger bound could
 * never be reached by the axis it exists to bound, and a smaller one would
 * refuse a fan-out over a legal set of attachments.
 */
export const MAX_RUN_GROUP_TARGETS = 10;

/**
 * Convex throws generic Errors from queries; the common authorization
 * failures ("not found", "unauthorized", "Not a member") all mean the same
 * thing to a v1 caller: this run/suite is not visible to you.
 *
 * Never a `ConvexHttpStatusError`: that answer came from Convex's HTTP layer
 * before the function ran, so it cannot be a refusal, and its body ("401
 * Unauthorized", "404 Not Found") would otherwise read as one. The read
 * translator answers it from its status instead.
 */
function isConvexNotVisibleError(error: unknown): boolean {
  if (error instanceof ConvexHttpStatusError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /not found|unauthorized|not a member/i.test(message);
}

type EvalReadPhase = "preflight" | "authorized";

/**
 * Read-translator options for the id-resolving read at the top of a route —
 * the suite/run/iteration/case lookup that authorizes a caller-supplied id.
 *
 * `redactedIsRefusal` because those refusals are plain errors production
 * Convex masks to "Server Error": without it a cross-tenant probe answered
 * 502 — an existence oracle, and on hosted a bare edge page in place of the
 * JSON envelope — instead of this 404 (MJ-021). Shared catches disable this
 * flag once the scope check succeeds, so later failures remain incidents.
 */
function scopedEvalReadOptions(
  notFoundMessage: string,
  phase: EvalReadPhase = "preflight",
) {
  return {
    scope: "v1.evals",
    notFoundMessage,
    redactedIsRefusal: phase === "preflight",
  } as const;
}

/**
 * For a catch that answers through the write translator or rethrows: a
 * status error there still reads by its status. See
 * `translateConvexStatusError`.
 */
const EVAL_RUN_STATUS_READ = {
  scope: "v1.evals",
  notFoundMessage: "Eval run not found",
} as const;

/**
 * Every id parameter on this surface is a Convex document id, so each one is
 * read through the shared shape gate rather than `c.req.param` directly — a
 * segment Convex's `v.id(...)` validator cannot parse answers 404 here instead
 * of becoming an unclassifiable upstream failure. See `convex-id-param.ts`.
 */
function evalIdParam(c: Context, param: string, resource: string): string {
  return requireConvexIdParam(c, param, {
    scope: "v1.evals",
    notFoundMessage: `${resource} not found`,
  });
}

/**
 * `projectId` on its way to a Convex `v.id('projects')` argument.
 *
 * Gated at the SINKS, not on every route, and the distinction is the whole
 * point. On most routes in this file the path's project id is only ever
 * compared against a document's own `projectId` field (`requireProjectMatch`),
 * where a malformed value simply fails the comparison and answers the 404 it
 * already answered — there is no defect there to close, and gating it would
 * only mean 404-ing on shape a beat earlier.
 *
 * Three call sites are different: they forward the path segment to Convex as a
 * validated document id — `hosts:listHosts`, `computerEnvironments:listEnvironments`,
 * `projectEnvironments:getEnvironment`. Those rejections travel through the
 * WRITE translator, which has no argument-validation branch at all, so a
 * malformed project segment lands on its terminal 500: `origin=mcpjam`,
 * captured, paging. Same defect as the run-id incident, one segment to the
 * left, reachable by the same caller that concatenates ids.
 *
 * Safe to reject on shape because v1 has no project-by-name door: `projects.ts`
 * resolves `:projectId` by `_id` string equality only, and the SDK resolves a
 * project NAME to an id client-side before it builds the path. Nothing but an
 * id has ever legitimately arrived here.
 */
function requireProjectIdShape(projectId: string): string {
  return requireConvexIdShape(projectId, "projectId", {
    scope: "v1.evals",
    notFoundMessage: "Project not found",
  });
}

/**
 * A deployment that predates the named Convex function.
 *
 * Checked FIRST wherever a route also classifies visibility: Convex's
 * missing-function prose contains "not found", and treating that as a hidden
 * run would turn an undeployed evaluator into "this run has no policy".
 */
function isConvexFunctionMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Could not find (public )?function/i.test(message);
}

function convexFunctionUnavailableError(message: string): WebRouteError {
  // Status is remapped by the v1 envelope: FEATURE_NOT_SUPPORTED is 422.
  return new WebRouteError(422, ErrorCode.FEATURE_NOT_SUPPORTED, message);
}

function requireProjectMatch(
  resource: { projectId?: unknown } | null | undefined,
  projectId: string,
  what: string,
): void {
  if (!resource || String(resource.projectId ?? "") !== projectId) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, `${what} not found`);
  }
}

/**
 * Read a suite and assert it belongs to the path's project. Convex enforces
 * membership; the project cross-check makes a valid id from ANOTHER of the
 * caller's projects read as NOT_FOUND rather than leaking across the scope the
 * path declares.
 */
async function readSuiteInProject(
  convexAuthToken: string,
  projectId: string,
  suiteId: string,
  phase: EvalReadPhase,
): Promise<SuiteDoc> {
  // Gated HERE rather than at each caller: the launch routes take `suiteId`
  // from the request BODY, where `RunEvalsRequestSchema` types it as a plain
  // string, and this function is the one funnel all of them pass through.
  requireConvexIdShape(suiteId, "suiteId", {
    scope: "v1.evals",
    notFoundMessage: "Eval suite not found",
  });
  let suite: SuiteDoc | null;
  try {
    suite = await createConvexClient(convexAuthToken).query(
      "testSuites:getTestSuite" as any,
      { suiteId },
    );
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found", phase),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  return suite!;
}

/** A suite's attached project environments, in attach order. */
function suiteEnvironmentIds(suite: SuiteDoc | null | undefined): string[] {
  return Array.isArray(suite?.environmentIds)
    ? suite!.environmentIds.map(String)
    : [];
}

/**
 * `"name" (id)` labels for the suite's attached environments, so an
 * environment 400 tells the caller which values ARE acceptable instead of
 * making them go look. Best-effort by design: a failed listing degrades to
 * bare ids rather than turning a clean 400 into a 500.
 */
async function describeAttachedEnvironments(
  convexAuthToken: string,
  projectId: string,
  environmentIds: string[],
): Promise<string> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows =
      ((await createConvexClient(convexAuthToken).query(
        "projectEnvironments:listEnvironments" as any,
        { projectId, includeArchived: true },
      )) as Array<Record<string, unknown>> | null) ?? [];
  } catch {
    rows = [];
  }
  const nameById = new Map(
    rows.map((row) => [
      String(row.environmentId ?? ""),
      String(row.name ?? ""),
    ]),
  );
  return environmentIds
    .map((id) => {
      const name = nameById.get(id);
      return name ? `"${name}" (${id})` : id;
    })
    .join(", ");
}

/**
 * Decide which project environment an eval operation on `suite` targets, and
 * reject every configuration the backend would refuse — HERE, at the route,
 * before any side effect (suite/case authoring, MCP connections, credit spend).
 *
 * SDK-side prevalidation would not protect a raw API caller and could not close
 * the race with a concurrent attachment edit, so this is the authoritative gate.
 * These messages are the route's own, so they survive Convex's production error
 * redaction — which is why the backend's equivalent rejections are not enough.
 *
 * Returns the environment id to launch with, or `undefined` for a legacy
 * (saved-server-selection) launch.
 *
 *  - explicit id      → must be attached to the suite, else 400;
 *  - omitted, 0 attached → legacy;
 *  - omitted, 1 attached → auto-selected. The backend resolves the sole
 *    attached environment for the run REGARDLESS, so deriving legacy servers
 *    here would connect one server set while stamping another into the run's
 *    `configSnapshot.environmentRef`;
 *  - omitted, >1 attached → 400 naming the candidates (the backend's own
 *    ambiguity rejection, surfaced before the work).
 *
 * Explicit servers on an environment-based suite are likewise a 400 rather than
 * a silent no-op: environment resolution wins outright in `startTestSuiteRun`,
 * so the override would be accepted and then ignored.
 */
async function assertEphemeralEnvironmentLaunchable(
  convexAuthToken: string,
  projectId: string,
  environmentId: string,
): Promise<void> {
  // The single funnel every ephemeral-environment launch passes through, and
  // the one place `environmentId` stops being a caller string: both launch
  // routes type it as `z.string().min(1)` and `getEnvironment` validates it as
  // `v.id('projectEnvironments')`. Gated here rather than at each caller for
  // the same reason `readSuiteInProject` gates its body `suiteId` — one funnel
  // beats three call sites that must each remember.
  requireConvexIdShape(environmentId, "environmentId", {
    scope: "v1.evals",
    notFoundMessage: "Environment not found",
  });
  requireProjectIdShape(projectId);
  const convex = createConvexClient(convexAuthToken);
  let row: {
    environmentId?: string;
    projectId?: string;
    archivedAt?: number;
    name?: string;
  } | null;
  try {
    row = (await convex.query(
      "projectEnvironments:getEnvironment" as any,
      { projectId, environmentId } as any,
    )) as typeof row;
  } catch (error) {
    throw translateConvexError(error);
  }
  if (!row) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      `Environment ${environmentId} was not found in this project.`,
      { reason: "ENVIRONMENT_NOT_FOUND", environmentId },
    );
  }
  if (row.archivedAt !== undefined) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Environment ${
        row.name ?? environmentId
      } is archived and cannot be launched.`,
      { reason: "ENVIRONMENT_ARCHIVED", environmentId },
    );
  }
}

export async function selectSuiteEnvironmentId(params: {
  convexAuthToken: string;
  projectId: string;
  suite: SuiteDoc;
  requestedEnvironmentId?: string;
  /** Whether the caller supplied a non-empty server override. */
  hasServerOverride: boolean;
  /** The request field that carries that override, for the 400 message. */
  serverField: string;
  /**
   * Compose-and-run: skip suite membership for a project-scoped, live env.
   * Still requires an explicit `requestedEnvironmentId`.
   */
  ephemeralEnvironment?: boolean;
}): Promise<string | undefined> {
  const {
    convexAuthToken,
    projectId,
    suite,
    requestedEnvironmentId,
    hasServerOverride,
    serverField,
    ephemeralEnvironment,
  } = params;
  const attached = suiteEnvironmentIds(suite);
  const describe = () =>
    describeAttachedEnvironments(convexAuthToken, projectId, attached);

  if (attached.length > 0 && hasServerOverride) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `This suite runs against project environments, which supply a closed server set that ${serverField} cannot override. Remove ${serverField}, or detach the suite's environments first.`,
      {
        reason: "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE",
        environmentIds: attached,
      },
    );
  }

  if (requestedEnvironmentId) {
    if (ephemeralEnvironment === true) {
      await assertEphemeralEnvironmentLaunchable(
        convexAuthToken,
        projectId,
        requestedEnvironmentId,
      );
      return requestedEnvironmentId;
    }
    if (!attached.includes(requestedEnvironmentId)) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        attached.length === 0
          ? `Environment ${requestedEnvironmentId} is not attached to this suite, which has no environments at all. Attach it first (PATCH the suite with environmentIds), then retry.`
          : `Environment ${requestedEnvironmentId} is not attached to this suite. Attached environments: ${await describe()}.`,
        {
          reason: "ENVIRONMENT_NOT_ATTACHED",
          environmentId: requestedEnvironmentId,
          environmentIds: attached,
        },
      );
    }
    return requestedEnvironmentId;
  }

  if (attached.length === 0) return undefined;
  if (attached.length === 1) return attached[0];
  throw new WebRouteError(
    400,
    ErrorCode.VALIDATION_ERROR,
    `This suite has multiple environments; name the one to use. Attached environments: ${await describe()}.`,
    { reason: "ENVIRONMENT_REQUIRED", environmentIds: attached },
  );
}

/**
 * Reject an `environmentIds` change that would strand the suite's schedule,
 * BEFORE the PATCH applies anything else.
 *
 * `setSuiteEnvironments` enforces this itself, but it runs last in a handler
 * that has already committed the name/description/hosts/executionConfig edits
 * by then — so a rejection there would return 400 with those edits persisted.
 * Prechecking here makes the common case ("you'd strand the schedule") leave
 * the suite untouched. The backend check remains the authority: it is the one
 * inside the transaction, and it is what closes the race with a concurrent
 * schedule edit between this read and that write.
 *
 * Mirrors `enforceScheduleUnpinOnEnvChange`: a DISABLED schedule's dangling pin
 * is not an error — the mutation strips it in the same transaction.
 */
function assertScheduleSurvivesEnvironmentChange(
  suite: SuiteDoc,
  nextEnvironmentIds: string[],
): void {
  const schedule = suite.schedule;
  if (!schedule) return;
  const pinned = schedule.environmentId
    ? String(schedule.environmentId)
    : undefined;
  const pinSurvives =
    pinned !== undefined && nextEnvironmentIds.includes(pinned);

  // A multi-environment result needs a surviving pin, because a scheduled run
  // launches ONE environment and the launch check rejects an unpinned
  // multi-environment suite — every scheduled run would fail until the
  // schedule paused itself on consecutive failures.
  if (
    schedule.enabled === true &&
    nextEnvironmentIds.length > 1 &&
    !pinSurvives
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "This suite's schedule is enabled but would not be pinned to any of the selected environments. Pin one (PATCH the schedule with environmentId) or disable the schedule first.",
      { reason: "SCHEDULE_ENVIRONMENT_PIN_REQUIRED" },
    );
  }
  if (pinned === undefined || pinSurvives) return;
  if (schedule.enabled === true) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Environment ${pinned} is pinned by this suite's enabled schedule. Point the schedule at an environment you are keeping, or disable it, before removing it.`,
      { reason: "SCHEDULE_ENVIRONMENT_PINNED", environmentId: pinned },
    );
  }
}

/**
 * The server set a fresh run of the suite will snapshot — what the manager
 * must connect for a rerun that omits `serverIds`. Mirrors the resolution
 * `startTestSuiteRun` performs (suite attachments / host config /
 * environment bindings); the backend query owns that logic so this surface
 * can never drift from what the run actually references.
 */
export async function fetchSuiteRunServerSelection(
  convexAuthToken: string,
  suiteId: string,
  namedHostId: string | undefined,
  phase: EvalReadPhase,
): Promise<{ serverIds: string[]; serverNames: string[] }> {
  // Keep the shape gates here so standalone callers cannot send malformed
  // ids into Convex's validators. The phase distinguishes a new host lookup
  // from fetching the saved selection of a suite already authorized.
  requireConvexIdShape(suiteId, "suiteId", {
    scope: "v1.evals",
    notFoundMessage: "Eval suite not found",
  });
  if (namedHostId !== undefined) {
    requireConvexIdShape(namedHostId, "namedHostId", {
      scope: "v1.evals",
      notFoundMessage: "Host not found",
    });
  }
  const convex = createConvexClient(convexAuthToken);
  let selection: {
    serverIds?: unknown;
    serverNames?: unknown;
  } | null;
  try {
    selection = await convex.query(
      "testSuites:getSuiteRunServerSelection" as any,
      { suiteId, ...(namedHostId ? { namedHostId } : {}) },
    );
  } catch (error) {
    // Deploy-order skew is tested BEFORE the shared translator: a backend
    // without the query yet is not an outage, and the explicit-serverIds
    // escape hatch keeps the surface usable. The translator's upstream branch
    // would answer 502 and page for it.
    const message = error instanceof Error ? error.message : String(error);
    if (/could not find public function/i.test(message)) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "This deployment cannot derive the suite's saved servers yet. Pass serverIds explicitly.",
      );
    }
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found", phase),
    );
  }

  // A null read means the suite itself wasn't found — match the file's other
  // Convex read-not-found semantics instead of misreporting it as a
  // saved-selection validation problem.
  if (selection == null) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval suite not found");
  }

  const serverIds = Array.isArray(selection.serverIds)
    ? selection.serverIds.map(String)
    : [];
  const serverNames = Array.isArray(selection.serverNames)
    ? selection.serverNames.map(String)
    : [];
  if (serverIds.length === 0) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Suite has no saved server selection to rerun against. Pass serverIds explicitly.",
      { suiteId, reason: "NO_SAVED_SERVER_SELECTION" },
    );
  }
  return { serverIds, serverNames };
}

// ── DTO mapping ──────────────────────────────────────────────────────

type RunDoc = Record<string, any>;
type IterationDoc = Record<string, any>;

const runResumeSelectionQuery = makeFunctionReference<
  "query",
  { runId: string },
  unknown
>("testSuites:getTestSuiteRunResumeSelection");

/**
 * The resume selection of a run the caller has already read, or undefined
 * when there is none or the read fails. It has its own query because it reads
 * every selected case and can exceed Convex's read limit on a huge run, and
 * that failure should omit this field while the run still returns.
 */
async function readRunResumeSelection(
  convex: ConvexHttpClient,
  runId: string,
): Promise<ReturnType<typeof parseResumeSelection>> {
  try {
    return parseResumeSelection(
      await convex.query(runResumeSelectionQuery, { runId }),
    );
  } catch (error) {
    logger.warn("[v1.evals] run resume selection unavailable", {
      scope: "v1.evals",
      detail: redactForLog(error),
    });
    return undefined;
  }
}

/** A run in the path's project, read with the caller's token. */
async function readSourceRun(
  convexAuthToken: string,
  projectId: string,
  runId: string,
): Promise<RunDoc> {
  let sourceRun: RunDoc | null;
  try {
    sourceRun = await createConvexClient(convexAuthToken).query(
      "testSuites:getTestSuiteRun" as any,
      { runId },
    );
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(sourceRun, projectId, "Eval run");
  return sourceRun!;
}

/**
 * The run a resume names, read like any source run but answered with the
 * backend's non-disclosing `RESUME_SOURCE_NOT_FOUND` when it is missing, not
 * the caller's, or from another suite.
 */
async function readResumeSourceRun(
  convexAuthToken: string,
  projectId: string,
  suiteId: string,
  runId: string,
): Promise<RunDoc> {
  const sourceRun = await readSourceRun(convexAuthToken, projectId, runId).catch(
    (error: unknown) => {
      throw error instanceof WebRouteError && error.status === 404
        ? resumeSourceNotFoundError()
        : error;
    },
  );
  if (String(sourceRun.suiteId) !== suiteId) throw resumeSourceNotFoundError();
  return sourceRun;
}

/**
 * The servers a run connected, read from its frozen snapshot, or none when the
 * snapshot names no server ids. A launch that sent `serverIds` without
 * `serverNames` leaves the suite, and so the snapshot, with those ids in
 * `servers` and no bindings; they are taken as they are.
 */
function snapshotServerSelection(run: RunDoc): {
  serverIds?: string[];
  serverNames?: string[];
} {
  const environment = run.configSnapshot?.environment;
  const bindings = environment?.serverBindings;
  const resolved = (Array.isArray(bindings) ? bindings : []).flatMap(
    (binding: {
      serverName?: unknown;
      projectServerId?: unknown;
      workspaceServerId?: unknown;
    }) => {
      const id = binding?.projectServerId ?? binding?.workspaceServerId;
      return typeof id === "string" && typeof binding.serverName === "string"
        ? [{ id, name: binding.serverName }]
        : [];
    },
  );
  if (resolved.length > 0) {
    return {
      serverIds: resolved.map(({ id }) => id),
      serverNames: resolved.map(({ name }) => name),
    };
  }
  const refs: unknown[] = Array.isArray(environment?.servers)
    ? environment.servers
    : [];
  return refs.length > 0 &&
    refs.every((ref) => typeof ref === "string" && looksLikeConvexId(ref))
    ? { serverIds: refs as string[] }
    : {};
}

/**
 * The target a resume that names none runs on, picked the way the backend's
 * `resumeTargetOf` picks it: the source run's environment, launched like an
 * ephemeral one when the suite no longer lists it, or the source run's host
 * while it is one of several still attached or the source launch named it.
 * A host run whose host the suite no longer runs on is refused. This route
 * connects the run's servers before the backend sees the launch, so it has to
 * agree. A default-host resume connects the servers the source run connected,
 * which the suite's saved selection may no longer name.
 */
function resumeTargetFor(
  suite: SuiteDoc,
  sourceRun: RunDoc,
): {
  environmentId?: string;
  ephemeralEnvironment?: true;
  namedHostId?: string;
  serverIds?: string[];
  serverNames?: string[];
} {
  const environmentId = sourceRun.configSnapshot?.environmentRef?.environmentId;
  if (environmentId) {
    return suiteEnvironmentIds(suite).includes(String(environmentId))
      ? { environmentId: String(environmentId) }
      : { environmentId: String(environmentId), ephemeralEnvironment: true };
  }
  const hostId = sourceRun.namedHostId;
  const environmentIds = suiteEnvironmentIds(suite);
  if (!hostId) {
    // A legacy or default-host run. Ordinary selection would pick an
    // environment attached since the stop, the same move the host branch
    // below refuses.
    if (environmentIds.length > 0) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `Run ${sourceRun._id} ran on the suite's default host, and this suite now runs on its environments. Detach the suite's environments to resume there, or name environmentId or namedHostId to resume on another target.`,
        { reason: "RESUME_HOST_UNAVAILABLE", environmentIds },
      );
    }
    return snapshotServerSelection(sourceRun);
  }
  const hostIds: string[] = Array.isArray(suite.hostAttachments)
    ? suite.hostAttachments.map((host: { namedHostId: unknown }) =>
        String(host.namedHostId),
      )
    : [];
  // With its host detached, or an environment attached since the stop, the
  // fallback below would launch on another host's or environment's servers.
  // Refuse before anything is prepared rather than continue the run elsewhere.
  if (!hostIds.includes(String(hostId)) || environmentIds.length > 0) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Run ${sourceRun._id} ran on host ${hostId}, which this suite no longer runs on. Reattach that host (and detach the suite's environments) to resume there, or name environmentId or namedHostId to resume on another target.`,
      {
        reason: "RESUME_HOST_UNAVAILABLE",
        namedHostId: String(hostId),
        hostIds,
        environmentIds,
      },
    );
  }
  return hostIds.length > 1 || sourceRun.namedHostRequested === true
    ? { namedHostId: String(hostId) }
    : {};
}

/**
 * Which project environment a run actually executed against, read from the
 * IMMUTABLE snapshot the run was stamped with — not from the suite's current
 * attachments, which may have been edited since. `null` for a legacy
 * (saved-server-selection) run. This is the audit half of environment-scoped
 * runs: without it a caller can launch into an environment but never confirm
 * which one, or at which revision, a finished run used.
 */
function toRunEnvironmentDto(run: RunDoc) {
  const ref = run.configSnapshot?.environmentRef;
  if (!ref || !ref.environmentId) return null;
  return {
    id: String(ref.environmentId),
    name: typeof ref.name === "string" ? ref.name : null,
    revision: typeof ref.revision === "number" ? ref.revision : null,
  };
}

/**
 * One advisory judge's persisted result, projected onto the public model.
 *
 * `goalCompletion` is one of SEVERAL judges on the run row — `groundedness`
 * sits beside it under the same four-fields-per-judge pattern — so the DTO
 * carries a `judges` envelope rather than a bare `judge` field, and a third
 * judge is a key here rather than a reshaped response.
 *
 * `status: null` means the judge was NEVER requested for this run, which is a
 * different answer from "requested and produced nothing".
 *
 * A FAILED job still carries whatever it measured: grading is per trial, so a
 * job that died partway produced real verdicts for the trials it reached, and
 * reporting none of them would discard work the customer paid for.
 *
 * A PENDING job carries `progress` and no cases. Its verdicts land on the
 * iterations as they are produced, but they are not projected here until the
 * job settles — a half-written `cases` array read twice would change under a
 * caller who is entitled to treat one response as one answer.
 *
 * `caseKey` keeps its persisted name. It is the stable AUTHORED-case identity,
 * not a Convex row id; calling it `caseId` at this boundary would invite
 * callers to join it against the case ids the case routes take.
 *
 * `iterationId` is what a caller joins on. Without it the only way to pair a
 * judge case with the iteration it graded was POSITION — `caseKey` is a random
 * `ui_*` storage key that matches nothing the case or iteration routes return,
 * so every consumer had to assume the judge's array order equals the
 * iterations' and hope. It is persisted on the judge case already (the save
 * mutation patches the iteration through it), so this exposes an existing
 * join key rather than inventing one. Optional in the DTO because rows written
 * before it was persisted carry none.
 */
function toRunJudgeDto(
  status: unknown,
  errorCode: unknown,
  result: Record<string, any> | undefined,
  toCase: (row: Record<string, any>) => Record<string, unknown>,
  progress?: unknown,
) {
  const terminal = status === "completed" || status === "failed";
  return {
    ...(progress ? { progress } : {}),
    ...(typeof result?.judgeTemplateVersion === "number"
      ? { judgeTemplateVersion: result.judgeTemplateVersion }
      : {}),
    ...(typeof result?.judgeTemplateHash === "string"
      ? { judgeTemplateHash: result.judgeTemplateHash }
      : {}),
    status:
      status === "pending" || status === "completed" || status === "failed"
        ? status
        : null,
    errorCode: typeof errorCode === "string" ? errorCode : null,
    summary: typeof result?.summary === "string" ? result.summary : null,
    generatedAt:
      typeof result?.generatedAt === "number" ? result.generatedAt : null,
    modelUsed: typeof result?.modelUsed === "string" ? result.modelUsed : null,
    threshold: typeof result?.threshold === "number" ? result.threshold : null,
    cases:
      terminal && Array.isArray(result?.cases) ? result.cases.map(toCase) : [],
  };
}

/** Advisory graders on a run, keyed by judge. See `toRunJudgeDto`. */
function toRunJudgesDto(run: RunDoc) {
  return {
    goalCompletion: toRunJudgeDto(
      run.goalCompletionStatus,
      run.goalCompletionErrorCode,
      run.goalCompletion,
      (row) => ({
        caseKey: String(row.caseKey ?? ""),
        ...(typeof row.iterationId === "string" && row.iterationId.length > 0
          ? { iterationId: row.iterationId }
          : {}),
        // A legacy row predates the status field and was, by definition,
        // scored. An UNKNOWN value is not defaulted into a valid one: the DTO
        // admits three states, and forwarding a fourth would have a caller
        // believe the judge reported something it cannot express.
        ...(row.status === undefined
          ? { status: "scored" as const }
          : row.status === "scored" ||
              row.status === "error" ||
              row.status === "skipped"
            ? { status: row.status }
            : {}),
        ...(typeof row.gradingKey === "string"
          ? { gradingKey: row.gradingKey }
          : {}),
        ...(typeof row.errorCode === "string"
          ? { errorCode: row.errorCode }
          : {}),
        ...(typeof row.judgeTemplateVersion === "number"
          ? { judgeTemplateVersion: row.judgeTemplateVersion }
          : {}),
        ...(typeof row.judgeTemplateHash === "string"
          ? { judgeTemplateHash: row.judgeTemplateHash }
          : {}),
        ...(typeof row.evidenceHash === "string"
          ? { evidenceHash: row.evidenceHash }
          : {}),
        ...(row.evidenceManifest
          ? { evidenceManifest: row.evidenceManifest }
          : {}),
        score:
          (row.status === undefined || row.status === "scored") &&
          typeof row.score === "number"
            ? row.score
            : null,
        passed: row.passed === true,
        reason: typeof row.reason === "string" ? row.reason : null,
        rubricHits: Array.isArray(row.rubricHits)
          ? row.rubricHits.map(String)
          : [],
      }),
      run.goalCompletionProgress,
    ),
    groundedness: toRunJudgeDto(
      run.groundednessStatus,
      run.groundednessErrorCode,
      run.groundedness,
      // Groundedness grades whether an answer is SUPPORTED by its trajectory,
      // so its per-case evidence is `unsupportedClaims`, not `rubricHits`.
      // Projected off the persisted fields rather than forced into one shape.
      (row) => ({
        caseKey: String(row.caseKey ?? ""),
        ...(typeof row.iterationId === "string" && row.iterationId.length > 0
          ? { iterationId: row.iterationId }
          : {}),
        score: typeof row.score === "number" ? row.score : null,
        passed: row.passed === true,
        reason: typeof row.reason === "string" ? row.reason : null,
        unsupportedClaims: Array.isArray(row.unsupportedClaims)
          ? row.unsupportedClaims.map(String)
          : [],
      }),
    ),
  };
}

/** The validated `creditRecovery` field for a run DTO, or nothing. */
function creditRecoveryProjection(value: unknown) {
  const recovery = parseCreditRecovery(value);
  return recovery ? { creditRecovery: recovery } : {};
}

/**
 * NO RUN-LEVEL `cost` BLOCK HERE, deliberately.
 *
 * An earlier revision took an optional `iterations` argument and summed a
 * `cost` block from it. Exactly one caller passed them — the decision-summary
 * route — and `assembleEvalRunDecisionSummary` builds its response from a
 * fixed set of fields rather than spreading the run DTO, so the block was
 * computed and then dropped on the floor. It reached no response and no
 * OpenAPI schema.
 *
 * Run-level cost IS on the public API, through the surface built for it: the
 * compare endpoint's `metrics.estimatedCostUsd` with its `costCoverage`,
 * which is what the SDK and CLI cost gates read. Per-iteration cost rides on
 * `toIterationDto`. Adding a total here would mean loading every iteration on
 * a detail read, or a run-level rollup stamped by the backend — either is a
 * real decision, not a spare argument.
 */
function toRunDto(run: RunDoc) {
  return {
    id: String(run._id),
    suiteId: String(run.suiteId),
    runNumber: run.runNumber ?? null,
    ...(run.name !== undefined ? { name: run.name } : {}),
    ...(run.tags !== undefined ? { tags: run.tags } : {}),
    ...(run.runMetadata !== undefined ? { runMetadata: run.runMetadata } : {}),
    ...(run.ciMetadata !== undefined ? { ciMetadata: run.ciMetadata } : {}),
    ...(run.runEvaluationsByCase !== undefined
      ? { runEvaluationsByCase: run.runEvaluationsByCase }
      : {}),
    status: run.status,
    result: run.result,
    summary: run.summary ?? null,
    source: run.source ?? "ui",
    // The run's DECLARED launcher, beside the stamped `source` above.
    //
    // The two answer different questions and neither replaces the other:
    // `source` says what the SERVER saw (every hosted launch is an API call),
    // `launcher` says what the launching process called itself. A client
    // rendering an origin resolves them in that order — verified attribution,
    // then declared launcher, then the stamp.
    //
    // OMITTED, never defaulted: a run with no launcher was not launched by any
    // of the three declarable origins, and inventing one would be a claim
    // nobody made.
    ...(run.launcher ? { launcher: run.launcher } : {}),
    // The VERIFIED half — the channel and API key the credential proved, as
    // minted by the backend. Narrowed to those two: `agentActionId` and
    // `requestId` are gateway-log joins with no meaning to an API caller.
    ...(run.attribution?.surface
      ? {
          attribution: {
            surface: run.attribution.surface,
            ...(run.attribution.apiKeyId
              ? { apiKeyId: run.attribution.apiKeyId }
              : {}),
          },
        }
      : {}),
    // Which account the run used on each server, as the API key's owner may
    // see it. Omitted when the run recorded none. See `toRunAccountsProjection`.
    ...toRunAccountsProjection(run.accountsAtRun),
    notes: run.notes ?? null,
    environment: toRunEnvironmentDto(run),
    ...(run.client
      ? {
          client: {
            id: run.client.namedHostId ?? null,
            name: run.client.name,
            source: run.client.source,
            ...(run.client.hostStyle !== undefined
              ? { hostStyle: run.client.hostStyle }
              : {}),
            ...(run.client.modelId !== undefined
              ? { modelId: run.client.modelId }
              : {}),
          },
        }
      : {}),
    ...(typeof run.runGroupId === "string"
      ? { runGroupId: run.runGroupId }
      : {}),
    // Rerun lineage. `rerunScope: "failed_cases"` means this run re-ran only
    // the cases of `rerunOfRunId` that did not pass, so its pass rate is
    // biased by that selection: it is never a suite's latest run, a trend
    // point, or a baseline. OMITTED on every other run.
    ...(typeof run.rerunOfRunId === "string"
      ? { rerunOfRunId: run.rerunOfRunId }
      : {}),
    ...(run.rerunScope === "failed_cases"
      ? { rerunScope: run.rerunScope as "failed_cases" }
      : {}),
    // The recovery a credit stop recorded on the run, so a reader gets the step
    // without walking iterations. Re-parsed, not forwarded raw: a stored value
    // that is malformed or carries an off-origin URL is dropped, never emitted.
    ...creditRecoveryProjection(run.creditRecovery),
    ...(typeof run.effectiveModelId === "string"
      ? { effectiveModelId: run.effectiveModelId }
      : {}),
    ...(run.modelSource === "client_default" ||
    run.modelSource === "override" ||
    run.modelSource === "case"
      ? { modelSource: run.modelSource }
      : {}),
    // Which engine the run actually executed on: `"emulated"` (the inspector's
    // own turn loop) or `"harness:<id>"` (a real agent runtime). Read from the
    // run's IMMUTABLE snapshot, where the platform derives it from the run's
    // own host config.
    //
    // OMITTED, never defaulted, when the snapshot has none: a run predating
    // the field recorded nothing, and rendering that as "emulated" would put a
    // claim on exactly the runs whose engine was never verified — the same
    // false-green this attribution exists to make impossible.
    ...(typeof run.configSnapshot?.executionEngine === "string"
      ? { executionEngine: run.configSnapshot.executionEngine }
      : {}),
    // Whether the run's score evidence verified at ingest. ABSENT means no
    // verdict was produced — a deployment that does not yet check integrity —
    // and a score gate must treat that exactly like `"invalid"`: absent
    // evidence is not valid evidence. Omitted rather than nulled so the DTO is
    // unchanged for every run predating integrity checking.
    ...toRunScoreIntegrity(run.scoreIntegrity),
    // The per-case grading evidence: which criterion decided this run, the
    // decision itself (validity first, then the task verdict, with the
    // denominators and reasons it was taken on), and the integrity error when
    // the run's own evidence could not be decided under it. ALL THREE ARE
    // ABSENT for a run decided by the suite-wide accuracy threshold — see
    // `toRunVerdictProjection`.
    //
    // A caller gating on `result` must read `verdictPolicyVersion` first: only
    // under per-case grading can `result` be `"inconclusive"`, because only
    // that criterion has a validity phase — and only then does
    // `verdictSummary` explain the decision.
    ...toRunVerdictProjection(run),
    // The waiver in force over this run's gate, or `null`.
    //
    // ON THE RUN, not behind a separate fetch, because `eval gate` already
    // GETs this run and computes its verdict client-side: carrying the waiver
    // here is what lets it fold one in and NAME it in every artifact it
    // writes, instead of flipping an exit code with nothing explaining why.
    //
    // `null` rather than omitted so a caller can distinguish "no waiver" from
    // "an older deployment that does not report one" — the same convention
    // `insights` and `judges` use. The platform gates it on being able to VIEW
    // the run rather than to grant a waiver; a waiver its readers cannot see
    // is not a visible waiver.
    gateWaiver: toGateWaiverDto(run.gateWaiver),
    // Whether this run's imported cases carry evidence a gate may rely on.
    //
    // OMITTED, not defaulted, when the platform did not report one: absence
    // says "this deployment has no opinion", and `{status: "legacy"}` says
    // "there were no imported cases". A gate that read the second where the
    // first was true would vouch for a run nobody had checked.
    ...toImportEligibilityProjection(run.importEligibility),
    createdAt: run.createdAt,
    completedAt: run.completedAt ?? null,
  };
}

/**
 * The eligibility projection, field by field, or nothing.
 *
 * Explicit rather than a spread of whatever the platform sent. This object
 * decides whether a run may gate a deploy, so its shape is part of the public
 * contract in a way a passthrough could not keep: an internal field added
 * upstream would be published here without anyone deciding to, and a MALFORMED
 * one would be republished as though it had been checked.
 *
 * A payload that fails these checks is dropped entirely rather than
 * partially projected. A gate cannot tell a missing field from a satisfied
 * one, so half a projection is worse than none — and none is already handled
 * correctly downstream as "older deployment, behave as before".
 */
function toImportEligibilityProjection(raw: unknown): {
  importEligibility?: Record<string, unknown>;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const status = source.status;
  if (status !== "legacy" && status !== "eligible" && status !== "incomplete") {
    return {};
  }
  if (typeof source.gateable !== "boolean") return {};
  if (typeof source.importedCaseCount !== "number") return {};

  // A required list is validated WHOLE, exactly like the scalars above.
  //
  // Coercing an absent or malformed list to `[]` would publish a projection
  // that reads as complete: an `eligible` run whose frozen approval receipts
  // silently became an empty array still says "imported cases ran with a
  // recorded decision", while the audit that made them runnable is simply
  // gone, and nothing on the wire distinguishes "approved by nobody" from
  // "we could not read who approved". `undefined` is the ONLY way this
  // function reports "no opinion", and a payload that is present but wrong
  // must not borrow it.
  const stringList = (value: unknown): string[] | undefined =>
    Array.isArray(value) &&
    value.every((entry): entry is string => typeof entry === "string")
      ? (value as string[])
      : undefined;

  const claimedExactCaseIds = stringList(source.claimedExactCaseIds);
  if (claimedExactCaseIds === undefined) return {};
  const approvedApproximationCaseIds = stringList(
    source.approvedApproximationCaseIds,
  );
  if (approvedApproximationCaseIds === undefined) return {};

  if (!Array.isArray(source.approvedApproximationReceipts)) return {};
  const receipts: Array<Record<string, unknown>> = [];
  for (const entry of source.approvedApproximationReceipts) {
    if (!entry || typeof entry !== "object") return {};
    const receipt = entry as Record<string, unknown>;
    // Every field of a receipt is load-bearing — who, when, why, and for which
    // case. A receipt missing any of them is not a weaker receipt; it is one a
    // reader would have to guess at. Dropping just that ENTRY would leave
    // `approvedApproximationCaseIds` naming a case with no receipt to explain
    // it, so the whole projection goes instead of a self-contradicting one.
    if (
      typeof receipt.testCaseId !== "string" ||
      typeof receipt.approvedBy !== "string" ||
      typeof receipt.approvedAt !== "number" ||
      typeof receipt.reason !== "string"
    ) {
      return {};
    }
    receipts.push({
      testCaseId: receipt.testCaseId,
      ...(typeof receipt.caseKey === "string"
        ? { caseKey: receipt.caseKey }
        : {}),
      ...(typeof receipt.sourceCaseKey === "string"
        ? { sourceCaseKey: receipt.sourceCaseKey }
        : {}),
      approvedBy: receipt.approvedBy,
      approvedAt: receipt.approvedAt,
      reason: receipt.reason,
    });
  }

  if (!Array.isArray(source.issues)) return {};
  const issues: Array<Record<string, unknown>> = [];
  for (const entry of source.issues) {
    if (!entry || typeof entry !== "object") return {};
    const issue = entry as Record<string, unknown>;
    // `code` is what names the problem. An issue without one explains nothing,
    // and a partial issue list understates how much is wrong with the run.
    if (typeof issue.code !== "string") return {};
    issues.push({
      code: issue.code,
      ...(typeof issue.testCaseId === "string"
        ? { testCaseId: issue.testCaseId }
        : {}),
      ...(typeof issue.caseKey === "string" ? { caseKey: issue.caseKey } : {}),
      ...(typeof issue.toolName === "string"
        ? { toolName: issue.toolName }
        : {}),
    });
  }

  return {
    importEligibility: {
      status,
      gateable: source.gateable,
      importedCaseCount: source.importedCaseCount,
      claimedExactCaseIds,
      approvedApproximationCaseIds,
      approvedApproximationReceipts: receipts,
      issues,
    },
  };
}

function toIterationDto(
  iteration: IterationDoc,
  vocabulary: EvalVocabulary = 1,
) {
  const snapshot = iteration.testCaseSnapshot ?? {};
  const startedAt =
    typeof iteration.startedAt === "number" ? iteration.startedAt : null;
  // Every lifecycle status that ENDS an iteration. `setup_failed` and
  // `skipped` are terminal exactly like the other four: the harness is done
  // with the trial, so its duration is measurable (a setup failure has a real
  // elapsed time) and withholding it would report `durationMs: null` for the
  // one class of failure an operator is trying to time.
  const isTerminal = isEvalIterationTerminalStatus(iteration.status);
  const durationMs =
    isTerminal && startedAt !== null && typeof iteration.updatedAt === "number"
      ? Math.max(
          iterationFinishedAt({
            finishedAt:
              typeof iteration.finishedAt === "number"
                ? iteration.finishedAt
                : undefined,
            updatedAt: iteration.updatedAt,
          }) - startedAt,
          0,
        )
      : null;
  return {
    id: String(iteration._id),
    testCaseId: iteration.testCaseId ? String(iteration.testCaseId) : null,
    // The case's SDK-DECLARED id, from the iteration's FROZEN snapshot — the
    // identity the suite declared when the run started, which survives the case
    // row being recreated. Kept beside `testCaseId` and never merged into it:
    // one is the author's durable name for the case and the other is this
    // deployment's row id, and a reader that cannot tell them apart cannot tell
    // a re-created case from a renamed one.
    //
    // OMITTED, never nulled, when the snapshot has none — a UI-authored case
    // declares no id, and every iteration predating declared ids has none — so
    // this is additive for every existing row.
    ...(typeof snapshot.caseId === "string" && snapshot.caseId.length > 0
      ? { caseId: snapshot.caseId }
      : {}),
    title: snapshot.title ?? null,
    iterationNumber: iteration.iterationNumber,
    status: iteration.status,
    result: iteration.result,
    model: snapshot.model ?? null,
    provider: snapshot.provider ?? null,
    startedAt,
    durationMs,
    tokensUsed: iteration.tokensUsed ?? null,
    usage: iteration.usage ?? null,
    actualToolCalls: iteration.actualToolCalls ?? [],
    expectedToolCalls: snapshot.expectedToolCalls ?? [],
    ...(snapshot.isNegativeTest === true ? { isNegativeTest: true } : {}),
    error: iteration.error ?? null,
    // OUR infrastructure failed this trial (a provider outage, a sandbox, an
    // account limit). It measured nothing about the server, and every score
    // excludes it. OMITTED on every trial without one.
    ...toInfraErrorProjection(iteration.infraError, iteration.metadata),
    ...toScoreProjection(iteration.metadata, vocabulary),
    ...toStageProjection(iteration.metadata),
    // Observable patterns in this trial's tool calls — a report beside the
    // verdict, never an input to one. ABSENT for every iteration that
    // predates the measurement; a reader must not render that as zero.
    ...toFrictionSignalsProjection(iteration.metadata),
    // The SUSPECTED condition behind one of those patterns, when step 2's
    // advisory judge ran. Never a cause, never a verdict input.
    ...toSuspectedConditionProjection(iteration.metadata),
    // What this iteration actually ran on. Re-read through the SDK's reader,
    // not passed through: known keys only, so nothing the row carries beyond
    // the contract crosses this boundary. OMITTED on rows written before the
    // record existed (and on a malformed one) — "not recorded", never a guess.
    ...toExecutionProjection(iteration.execution),
    ...toCodeGradingProjection(iteration.metadata),
    // Where this iteration stands with the goal judge, as the platform
    // decides it. The run's `judges.goalCompletion` is the grading job's.
    ...toGoalJudgeResultProjection(iteration.judges),
  };
}

// Public per-authored-step result. Explicit projection (not a passthrough) so no
// internal/blob field — `metadata`, `predicates`, `screenshotBlobId`,
// `authoredStepId`, `stepResults` raw rows — can ever leak past this boundary.
// `evidence` is omitted entirely when the step produced none.
function toStepResultDto(step: EvalStepReplay) {
  const ev = step.evidence;
  // Artifact links only as signed `/web/artifact` links (MJ-005).
  const screenshotUrl = publicArtifactLink(ev?.screenshotUrl);
  const videoUrl = publicArtifactLink(ev?.videoUrl);
  const evidence = ev
    ? {
        ...(ev.toolCalls?.length ? { toolCalls: ev.toolCalls } : {}),
        ...(screenshotUrl ? { screenshotUrl } : {}),
        ...(videoUrl
          ? {
              videoUrl,
              // With the URL, never without: metadata for a video this row
              // does not carry describes a recording nobody can reach.
              ...(ev.videoMeta ? { videoMeta: ev.videoMeta } : {}),
            }
          : {}),
        ...(typeof ev.videoOffsetMs === "number"
          ? { videoOffsetMs: ev.videoOffsetMs }
          : {}),
        ...(ev.source ? { source: ev.source } : {}),
        ...(ev.locatorLabel ? { locatorLabel: ev.locatorLabel } : {}),
      }
    : undefined;
  return {
    stepId: step.stepId,
    stepIndex: step.stepIndex,
    kind: step.kind,
    status: step.status === "not_applicable" ? "skipped" : step.status,
    reason: step.reason ?? null,
    ...(evidence && Object.keys(evidence).length > 0 ? { evidence } : {}),
  };
}

// ── Public eval-edit surface: schemas, translation, DTOs ─────────────
//
// The public model speaks the eval vocabulary (settings, checks, judge, match
// options, environment, hosts, execution config). These helpers translate it
// to/from the internal Convex suite/case model. No internal field name (Convex
// mutation names, defaultPredicates, namedHostId, …) crosses this boundary.
// Match options translate in `eval-match-options.ts`.

// Public "checks" are whole-run global gates (`defaultPredicates` / case
// `predicates` envelope). Scenario checks belong in `steps` as assert steps.
//
// `type` is CLOSED against the kinds this build can evaluate. It used to be
// any non-empty string, which meant a typo or a kind from a newer client was
// accepted, persisted, and then failed closed as "unknown predicate type" on
// every trial of every run of that suite — a red suite whose cause is three
// layers away from the mistake. A 400 at the write boundary names it where it
// happened. The rest of the object stays `passthrough`: the per-kind fields
// are validated by the Convex mutation's own `assertValidPredicate`, and
// restating them here is a second copy that will drift.
const publicCheckSchema = z
  .object({
    type: z
      .string()
      .min(1)
      .refine((type) => (PREDICATE_KINDS as readonly string[]).includes(type), {
        message:
          "unknown check type; this deployment evaluates: " +
          [...PREDICATE_KINDS].sort().join(", "),
      }),
  })
  .passthrough();

// ── Case DTO ─────────────────────────────────────────────────────────

type CaseDoc = Record<string, any>;

/**
 * Project an internal case doc onto the public `steps` array (`TestStep[]`) —
 * the inverse of `stepsToInternalCaseFields`. Reuses the shared adapters so the
 * round-trip matches the authoring contract:
 *   - `widget_probe` + `probeConfig` → a single `toolCall` step;
 *   - multi-turn `promptTurns`        → `promptTurnsToSteps` (prompt + asserts);
 *   - single-turn prompt case         → one `prompt` step + `toolCalledWith`
 *                                       asserts from top-level `expectedToolCalls`.
 */
function internalCaseToSteps(testCase: CaseDoc): TestStep[] {
  const storedSteps = normalizeSteps(testCase.steps);
  if (storedSteps.length > 0) {
    return storedSteps;
  }

  if (testCase.caseType === "widget_probe" && testCase.probeConfig) {
    return [
      probeConfigToToolCallStep(
        `${String(testCase._id)}-call`,
        testCase.probeConfig as ProbeConfig,
      ),
    ];
  }

  const turns = Array.isArray(testCase.promptTurns)
    ? (testCase.promptTurns as PromptTurn[])
    : [];
  if (turns.length > 0) {
    return promptTurnsToSteps(turns);
  }

  // Single-turn prompt case: synthesize a prompt step + its expected-call asserts.
  const steps: TestStep[] = [
    {
      id: `${String(testCase._id)}-prompt`,
      kind: "prompt",
      prompt: typeof testCase.query === "string" ? testCase.query : "",
    },
  ];
  const expected = Array.isArray(testCase.expectedToolCalls)
    ? testCase.expectedToolCalls
    : [];
  expected.forEach((c: any, i: number) => {
    steps.push({
      id: `${String(testCase._id)}-expect-${i}`,
      kind: "assert",
      assertion: {
        type: "toolCalledWith",
        toolName: String(c?.toolName ?? ""),
        args: { args: c?.arguments ?? {} },
      },
    });
  });
  return steps;
}

/**
 * The three CLAIM fields of a stored import record, and nothing else.
 *
 * The persisted row is a superset: alongside the claim it can carry acceptance
 * bookkeeping the platform wrote (`acceptedBy`, `acceptedAt`, and friends).
 * Spreading the stored object would publish internal fields the public contract
 * never promised and cannot take back, so this picks the three fields by name
 * and validates the status against the closed vocabulary rather than trusting
 * whatever the row happens to hold.
 *
 * Returns `undefined` for a native case and for a row whose status is not one
 * we know — an unreadable claim is reported as no claim rather than as a claim
 * whose meaning the caller has to guess.
 */
function toPublicCaseImportClaim(
  raw: unknown,
): { status: string; sourceCaseKey?: string; note?: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const status = record.status;
  if (
    typeof status !== "string" ||
    !(IMPORT_MAPPING_STATUSES as readonly string[]).includes(status)
  ) {
    return undefined;
  }
  return {
    status,
    ...(typeof record.sourceCaseKey === "string" && record.sourceCaseKey
      ? { sourceCaseKey: record.sourceCaseKey }
      : {}),
    ...(typeof record.note === "string" && record.note
      ? { note: record.note }
      : {}),
  };
}

function toCaseDto(testCase: CaseDoc, vocabulary: EvalVocabulary = 1) {
  const importClaim = toPublicCaseImportClaim(testCase.import);
  const accounts = accountSelectionsForRead(testCase.accounts);
  return {
    ...(accounts ? { accounts } : {}),
    id: String(testCase._id),
    // The EFFECTIVE declared identity — what the case answers to in a suite
    // file, an import, or a CLI argument — so a caller can read back the id it
    // authored (and see which id won when a retry replayed onto a stored row).
    //
    // Deliberately not folded into `id`. That field is the platform row id
    // every case route takes as its path parameter and every selector resolves
    // against; giving one name two meanings would break each of them. Absent on
    // cases authored before declared identity existed.
    ...(typeof testCase.declaredCaseId === "string"
      ? { declaredId: testCase.declaredCaseId }
      : {}),
    title: testCase.title ?? "",
    // An assert step's assertion carries a role too, and it is stored beside
    // the case's own checks — so it projects the same way.
    steps: projectStepRolesForVocabulary(
      internalCaseToSteps(testCase),
      vocabulary,
    ),
    ...(testCase.expectedOutput !== undefined
      ? { expectedOutput: testCase.expectedOutput }
      : {}),
    iterations: typeof testCase.runs === "number" ? testCase.runs : 1,
    // The v2 per-case OVERRIDES, projected under their canonical names and
    // omitted when the case inherits the suite default.
    //
    // `repetitions` is not a second spelling of `iterations` above: that field
    // is the legacy `runs` count, which a v2 case keeps as its
    // legacy-compatible projection, and the legacy resolver reads it as a floor
    // (`max(runs, minimumIterations)`). This one is "the case's value, else the
    // suite's". `passThreshold` is a FRACTION in [0,1] and is never derived
    // from `settings.minimumAccuracy`, which is a suite-wide percent.
    ...(typeof testCase.repetitions === "number"
      ? { repetitions: testCase.repetitions }
      : {}),
    ...(typeof testCase.passThreshold === "number"
      ? { passThreshold: testCase.passThreshold }
      : {}),
    isNegative: testCase.isNegativeTest === true,
    ...(testCase.scenario !== undefined ? { scenario: testCase.scenario } : {}),
    models: Array.isArray(testCase.models)
      ? testCase.models.map((m: any) => ({
          // COMPUTED: the selection's model when it has one (a store-once
          // entry keeps the selection as its only copy), else the bare id.
          model: String(computedModelId(m.selection, m.model) ?? m.model),
          ...(m.provider
            ? { provider: String(m.provider) }
            : typeof m.selection?.provider === "string"
              ? { provider: String(m.selection.provider) }
              : {}),
          // The saved selection the UI (or the API) stored for this model. A
          // STORED legacy one (`source: "legacy"`) means "own key only".
          ...(m.selection ? { selection: m.selection } : {}),
          ...(m.selection && selectionOriginField(m.selectionOrigin)
            ? { selectionOrigin: selectionOriginField(m.selectionOrigin) }
            : {}),
        }))
      : [],
    ...(testCase.matchOptions
      ? { matchOptions: toPublicMatchOptions(testCase.matchOptions) }
      : {}),
    ...(testCase.judgeConfigOverride?.goalCompletion
      ? { judge: testCase.judgeConfigOverride.goalCompletion }
      : {}),
    ...(testCase.suppressedSuiteStandardCheckIds !== undefined
      ? {
          suppressedSuiteStandardCheckIds:
            testCase.suppressedSuiteStandardCheckIds,
        }
      : {}),
    ...(testCase.predicates
      ? {
          checks: {
            mode: testCase.predicates.mode,
            // Vocabulary 1 gets the stored spelling verbatim; only a caller
            // that asked for 2 sees `required`. A published `eval gate`
            // filters definition roles on the literal `"gating"`, so an
            // unannounced rename in a response would empty its gating set.
            list:
              projectCheckRolesForVocabulary(
                testCase.predicates.list ?? [],
                vocabulary,
              ) ?? [],
          },
        }
      : {}),
    ...(typeof testCase.intent === "string" ? { intent: testCase.intent } : {}),
    ...(testCase.kind === "capability" || testCase.kind === "regression"
      ? { kind: testCase.kind }
      : {}),
    ...(testCase.source ? { source: testCase.source } : {}),
    ...(importClaim ? { import: importClaim } : {}),
    ...(Array.isArray(testCase.inputAnswers)
      ? { inputAnswers: testCase.inputAnswers }
      : {}),
    ...(Array.isArray(testCase.toolApprovals)
      ? { toolApprovals: testCase.toolApprovals }
      : {}),
    failOnToolError: failsOnToolError(testCase.advancedConfig),
    createdAt: testCase.createdAt ?? null,
    updatedAt: testCase.updatedAt ?? null,
  };
}

// ── Suite-detail DTO ─────────────────────────────────────────────────

type SuiteDoc = Record<string, any>;

/**
 * Judge slots a suite can store that this API does not write. A PATCH carries
 * each one forward from the stored suite, so an edit to goal completion never
 * reads to the platform as a deliberate clear of another judge.
 */
const PUBLIC_UNWRITABLE_JUDGE_SLOTS = ["groundedness", "rubricChecks"] as const;

function toSuiteDetailDto(
  suite: SuiteDoc,
  execConfig: any,
  resolved: { computerEnvironmentName?: string | null } = {},
  vocabulary: EvalVocabulary = 1,
) {
  const goal =
    suite.judgePolicy?.effective ?? suite.judgeConfig?.goalCompletion;
  const accounts = accountSelectionsForRead(suite.accounts);
  return {
    ...(accounts ? { accounts } : {}),
    id: String(suite._id),
    ...(typeof suite.declaredSuiteId === "string"
      ? { declaredId: suite.declaredSuiteId }
      : {}),
    /**
     * WHERE THIS SUITE'S CONFIGURATION LIVES — `"ci"` when it is owned by a
     * committed suite file or by SDK ingest, `"app"` otherwise.
     *
     * An API caller could not see this at all before. `declaredId` above is
     * only half the answer (a suite created by SDK ingest has none), and
     * without the whole answer the first sign that a suite is read-only was a
     * 409 on a write the caller had no way to know would be refused.
     *
     * A CI-owned suite still RUNS from here as configured; a launch that would
     * write it is refused (`evalLaunchWritesSuite`). What it refuses is
     * configuration: name, settings, environments, schedule, models, skills,
     * host config and cases. Its suite file writes as itself by sending
     * `declaredSuiteId` on the routes that take it; an SDK-created suite has
     * no file. Either can be duplicated in the app for an editable copy.
     */
    managedBy: isCiOwnedSuiteDoc(suite) ? "ci" : "app",
    name: suite.name ?? null,
    description: suite.description ?? null,
    projectId: suite.projectId ? String(suite.projectId) : null,
    environment: {
      servers: Array.isArray(suite.environment?.servers)
        ? suite.environment.servers.map(String)
        : [],
      // The sandbox image this suite's eval runs boot from. `null` = the
      // provider's default base image. The NAME rides along beside the id so a
      // caller can echo back what it set without a second lookup — it is what
      // the picker shows and what a person recognizes.
      computerEnvironment: suite.environment?.computerEnvironmentId
        ? {
            id: String(suite.environment.computerEnvironmentId),
            name: resolved.computerEnvironmentName ?? null,
          }
        : null,
    },
    executionConfig: execConfig
      ? {
          // COMPUTED from the selection when there is one; an unlabelled
          // config still reports its bare id.
          model: computedModelId(execConfig.modelSelection, execConfig.modelId),
          systemPrompt: execConfig.systemPrompt,
          temperature: execConfig.temperature,
          ...(execConfig.modelSelection
            ? { modelSelection: execConfig.modelSelection }
            : {}),
          ...(execConfig.modelSelection &&
          selectionOriginField(execConfig.modelSelectionOrigin)
            ? {
                modelSelectionOrigin: selectionOriginField(
                  execConfig.modelSelectionOrigin,
                ),
              }
            : {}),
        }
      : null,
    hosts: Array.isArray(suite.hostAttachments)
      ? suite.hostAttachments.map((h: any) => ({
          id: String(h.namedHostId),
          name: h.hostName ?? "",
          ...(Array.isArray(h.resolvedServerNames)
            ? { servers: h.resolvedServerNames.map(String) }
            : {}),
        }))
      : [],
    // Attach-ordered project environments. Writable via PATCH
    // (`environmentIds`: non-empty array sets/replaces, `null` clears).
    environmentIds: Array.isArray(suite.environmentIds)
      ? suite.environmentIds.map(String)
      : [],
    settings: {
      // `null` on a v2 suite, whatever the column still holds.
      //
      // `applyVerdictPolicySettings` upgrades a suite by ADDING
      // `verdictPolicyDefaults`; it cannot remove `defaultPassCriteria`,
      // because the platform's `updateTestSuite` types that argument
      // `v.optional(passCriteriaValidator)` — there is no null to send, so
      // there is no way to clear it from here. The column therefore keeps a
      // percent that NOTHING reads once the suite is v2.
      //
      // Reporting it anyway put a dead percent beside the live fraction in
      // `verdictPolicyDefaults` and left a reader to guess which one decides.
      // Worse, `mcpjam cloud eval export` reads exactly this field and writes
      // it into a suite file as `defaults.passThreshold` — a file claiming a
      // threshold the platform does not use. A v2 suite has no legacy floor in
      // effect, and `null` is what "no floor in effect" already means here.
      minimumAccuracy:
        !isEvalVerdictPolicyV2(suite.verdictPolicyVersion) &&
        typeof suite.defaultPassCriteria?.minimumPassRate === "number"
          ? suite.defaultPassCriteria.minimumPassRate
          : null,
      // `null` = no floor, which is the suite's real state rather than a
      // stand-in for 1: a floor of 1 and no floor at all produce the same
      // runs today, but only one of them is something the user chose.
      minimumIterations:
        typeof suite.minIterations === "number" ? suite.minIterations : null,
      // `null` = nothing authored, so every clock resolves to the platform
      // default. Readable because it is writable: a caller that could PATCH a
      // budget and never read it back cannot tell a stored value from a
      // dropped one, which is precisely the bug this pair closes.
      executionBudgets: suite.executionBudgets ?? null,
      matchOptions: toPublicMatchOptions(suite.defaultMatchOptions),
      checks:
        projectCheckRolesForVocabulary(
          Array.isArray(suite.defaultPredicates) ? suite.defaultPredicates : [],
          vocabulary,
        ) ?? [],
      // FULLY RESOLVED, every field layered over GOAL_COMPLETION_DEFAULTS —
      // the same resolution the backend's `resolveGoalCompletionConfig`
      // performs before grading. Reporting a raw field next to a resolved one
      // (the old `enabled: true` beside `model: null`) described a suite state
      // that never exists at run time, and left a caller unable to echo back
      // what its own PATCH will grade with.
      judge: {
        enabled: goal?.enabled ?? GOAL_COMPLETION_DEFAULTS.enabled,
        // COMPUTED from the judge's saved selection when it has one.
        model:
          computedModelId(goal?.judgeSelection, goal?.judgeModel) ??
          GOAL_COMPLETION_DEFAULTS.judgeModel,
        // The judge's saved model choice (a STORED legacy one means "own key
        // only"), and the marker a conversion leaves beside it.
        ...(goal?.judgeSelection
          ? { judgeSelection: goal.judgeSelection }
          : {}),
        ...(goal?.judgeSelection &&
        selectionOriginField(goal?.judgeSelectionOrigin)
          ? {
              judgeSelectionOrigin: selectionOriginField(
                goal.judgeSelectionOrigin,
              ),
            }
          : {}),
        // `autoRun` is the flag that makes grading HAPPEN; `enabled` alone only
        // makes the judge available to a manual request.
        ...(goal?.autoRun !== undefined ? { autoRun: goal.autoRun } : {}),
        ...(suite.judgePolicy
          ? {
              automatic: suite.judgePolicy.automatic,
              contractVersion: suite.judgePolicy.contractVersion,
            }
          : {}),
        threshold:
          typeof goal?.threshold === "number"
            ? goal.threshold
            : GOAL_COMPLETION_DEFAULTS.threshold,
        // Readable now that it is writable. The PATCH above forwards a judge
        // role for the first time, and a field a caller can set but not read
        // back is one it cannot reconcile — a canonical client projects a GET
        // into its next write.
        //
        // Projected, never echoed raw: after the storage switch this field
        // holds `required`, and a published `eval gate` filters judge roles on
        // the literal `"gating"`.
        ...(goal?.role !== undefined
          ? { role: projectRoleForVocabulary(goal.role, vocabulary) }
          : {}),
        ...(goal?.severity === "warn" ? { severity: "warn" as const } : {}),
        // Stored groundedness, when present. Not resolved over defaults —
        // C1 registers no configurable groundedness defaults.
        ...(suite.judgeConfig?.groundedness
          ? {
              groundedness: {
                role: "advisory" as const,
                model: suite.judgeConfig.groundedness.judgeModel ?? null,
                threshold:
                  typeof suite.judgeConfig.groundedness.threshold === "number"
                    ? suite.judgeConfig.groundedness.threshold
                    : null,
                ...(suite.judgeConfig.groundedness.severity === "warn"
                  ? { severity: "warn" as const }
                  : {}),
              },
            }
          : {}),
        // The suite's own criteria, so a caller can read back what it wrote.
        // `null` for a suite with none — distinct from an empty list, which the
        // write side refuses precisely because "asks nothing" is not "absent".
        rubric: suite.judgeRubric
          ? {
              ...(Array.isArray(suite.judgeRubric.criteria)
                ? {
                    criteria: suite.judgeRubric.criteria.map(
                      (criterion: any) => ({
                        id: String(criterion.id),
                        label: String(criterion.label),
                        ...(typeof criterion.description === "string"
                          ? { description: criterion.description }
                          : {}),
                        ...(typeof criterion.required === "boolean"
                          ? { required: criterion.required }
                          : {}),
                      }),
                    ),
                  }
                : {}),
              ...(typeof suite.judgeRubric.instructions === "string"
                ? { instructions: suite.judgeRubric.instructions }
                : {}),
            }
          : null,
      },
      // The v2 verdict policy this suite's runs are decided under, with the
      // defaults a case inherits. ABSENT for a legacy suite — its runs are
      // decided by `minimumAccuracy` (a suite-wide percent) against
      // `max(case.iterations, minimumIterations)`, which is a different
      // resolver and not expressible here.
      ...toSuiteVerdictPolicyDto(suite),
      // WHICH policy decides this suite's runs, as one word.
      //
      // The fields above already say it by their presence, but "absent means
      // legacy" is a rule every caller has to know and half of them will not:
      // a legacy suite and a v2 suite whose defaults failed validation project
      // the same missing `verdictPolicyVersion`. Naming it removes the
      // inference, and it is what tells a caller whether to send
      // `minimumAccuracy` or `passThreshold` — the two are refused together.
      policy: isEvalVerdictPolicyV2(suite.verdictPolicyVersion)
        ? ("v2" as const)
        : ("legacy" as const),
      // Live quality-gate policy. `null` when the suite has none — that is
      // `not_configured` at evaluate time, not an absent feature.
      qualityGate: toQualityGateDto(suite.gatePolicy),
      // EFTW-90, as stored (the platform normalized them on write).
      codeEvaluators: suite.codeEvaluators ?? [],
      scripts: suite.scripts ?? null,
      grading: suite.grading ?? null,
    },
    schedule: {
      enabled: suite.schedule?.enabled === true,
      intervalMinutes:
        typeof suite.schedule?.intervalMinutes === "number"
          ? suite.schedule.intervalMinutes
          : null,
      environmentId: suite.schedule?.environmentId
        ? String(suite.schedule.environmentId)
        : null,
      // A schedule is not a boolean. It runs AS somebody, it pauses itself on
      // quota, on lost authorization and on repeated failure, and it has a next
      // due time — none of which `enabled: true` can express. A caller reading
      // only `enabled` on a suite whose schedule paused itself a week ago
      // reports a healthy automation that has not run since.
      state:
        typeof suite.schedule?.state === "string" ? suite.schedule.state : null,
      createdBy: suite.schedule?.createdByUserId
        ? String(suite.schedule.createdByUserId)
        : null,
      nextDueAt:
        typeof suite.scheduleNextDueAt === "number"
          ? suite.scheduleNextDueAt
          : null,
      consecutiveFailures:
        typeof suite.schedule?.consecutiveFailures === "number"
          ? suite.schedule.consecutiveFailures
          : 0,
    },
    // The suite's revision number, or `null` on a deployment that does not
    // record revisions yet. Send it back as `expectedRevisionNumber` on a
    // PATCH to make that edit a compare-and-set.
    revisionNumber:
      typeof suite.revisionNumber === "number" ? suite.revisionNumber : null,
    createdAt: suite.createdAt ?? null,
    updatedAt: suite.updatedAt ?? null,
  };
}

function toQualityGateDto(value: unknown): SuiteGatePolicyV1 | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const parsed = suiteGatePolicySchema.safeParse(value);
  return parsed.success ? parsed.data : (value as SuiteGatePolicyV1);
}

/** Map a HostConfigDtoV2 (from getSuiteConfig) back to a HostConfigInputV2. */
function hostConfigDtoToInput(dto: any): Record<string, unknown> {
  const opt = (key: string) =>
    dto[key] !== undefined ? { [key]: dto[key] } : {};
  return {
    hostStyle: dto.hostStyle,
    modelId: dto.modelId,
    systemPrompt: dto.systemPrompt,
    temperature: dto.temperature,
    requireToolApproval: dto.requireToolApproval,
    connectionDefaults: dto.connectionDefaults,
    clientCapabilities: dto.clientCapabilities,
    hostContext: dto.hostContext,
    ...opt("progressiveToolDiscovery"),
    ...opt("runUnloadedToolCalls"),
    ...opt("requireNativeToolDiscovery"),
    ...opt("respectToolVisibility"),
    ...opt("modelVisibleMcpToolResults"),
    ...opt("mcpToolResultImageRendering"),
    ...opt("modelSelection"),
    ...opt("modelSelectionOrigin"),
    ...opt("harness"),
    ...opt("computer"),
    ...opt("serverIds"),
    ...opt("optionalServerIds"),
    ...opt("builtInToolIds"),
    ...opt("hostCapabilitiesOverride"),
    ...opt("chatUiOverride"),
    ...opt("mcpProfile"),
    ...opt("serverConnectionOverrides"),
  };
}

/**
 * The provider for `id` when it can be ATTRIBUTED, else undefined.
 *
 * Three sources, most specific first:
 *
 *  1. the shared catalog, for BOTH bare and qualified ids. The catalog carries
 *     more vendors than the classifier's prefix map does, so gating this lookup
 *     on "no slash" would answer `cohere/command-a` from the map's catch-all
 *     (Ollama) while the catalog is sitting right there knowing it is Cohere;
 *  2. the shared classifier, so this route agrees with
 *     `buildSyntheticModelDefinition`, the chat-session fallback, and the
 *     backend mirror on prefixes and aliases — `meta-llama/...` is `meta`, not
 *     `meta-llama`, and `mistralai/...` is `mistral`;
 *  3. the id's own vendor prefix, for a qualified id neither of the first two
 *     recognizes. The classifier's final answer for those is its bare-id
 *     catch-all (`ollama`), which is right for `llama3` and wrong for
 *     `newvendor/some-model` — a literal prefix is the vendor the author wrote.
 *
 * Undefined ONLY for a bare id nothing recognizes, where `ollama` is the
 * classifier's guess rather than knowledge. Callers that must store a provider
 * take that guess (`providerForModelId`); callers that can defer instead defer.
 */
function attributedProvider(id: string): string | undefined {
  const match = modelLookup().find(
    (m) => String(m.id) === id || String(m.id).endsWith(`/${id}`),
  );
  if (match) return String(match.provider);
  const classified = classifyModelIdProvider(id)?.provider;
  if (classified && classified !== "ollama") return classified;
  // `> 0`, not `>= 0`: a leading slash makes the prefix empty, and an empty
  // provider is worse than the catch-all it would replace.
  const slash = id.indexOf("/");
  if (slash > 0) return id.slice(0, slash);
  // A bare id nothing above recognized. `classified` is `ollama` here — the
  // classifier's catch-all — and returning it would make this function total,
  // which is the whole distinction it exists to draw.
  return undefined;
}

/**
 * Resolve a model id's provider, for a caller that must persist one.
 *
 * TOTAL for any non-blank id: an unattributable BARE id falls back to the
 * classifier's `ollama` catch-all, since the open-namespace providers are the
 * only ones where an id we cannot place is still plausibly runnable. Blank ids
 * are rejected up front, as a 400, rather than reported as an unresolvable
 * provider — so callers never need a "couldn't derive it" branch.
 */
function providerForModelId(modelId: string): string {
  // Trim FIRST, exactly as `classifyModelIdProvider` does. Without it a padded
  // bare catalog id misses the lookup and falls through to the classifier's
  // bare-id catch-all, so `" claude-sonnet-4-5 "` would be attributed to
  // Ollama rather than to its real vendor.
  const id = requireNonBlankModelId(modelId);
  return attributedProvider(id) ?? "ollama";
}

/**
 * A persisted `{ model, provider }` entry from an authored one.
 *
 * The id is TRIMMED for the value we STORE, not merely for the provider lookup.
 * It is persisted verbatim, sent to the provider verbatim, and compared
 * verbatim against environment and host model ids downstream, so keeping
 * `" gpt-4o "` would mint a model that resolves to the right provider and then
 * matches nothing. Same normalization as `withTrimmedModelId` on the host write
 * boundary and the backend's `normalizeModelId`.
 *
 * A target written `mcpjam/<vendor>/<model>` is stored as the hosted pick it
 * names (`canonicalTargetModelEntry`), and one whose prefixed id is not a
 * hosted catalog id is refused here: stored, it would run as provider
 * `mcpjam`, which no rail serves.
 */
function toPersistedModelEntry(sent: {
  model: string;
  provider?: string;
  selection?: RequestedModelSelection | null;
}): {
  model: string;
  provider: string;
  selection?: RequestedModelSelection;
} {
  const entry = canonicalTargetModelEntry(sent);
  const model = requireNonBlankModelId(entry.model);
  // A non-hosted selection names its own model; the mismatch check below
  // answers a prefixed id beside one.
  if (
    isUnmappedHostedTarget(model) &&
    (!entry.selection || entry.selection.source === "hosted")
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `models[].model "${model}" is not a model MCPJam hosts. Use a hosted catalog id after "mcpjam/" (for example "mcpjam/anthropic/claude-haiku-4.5"), or drop the prefix to run on your own key.`,
    );
  }
  // A saved selection is FOR one model. Refuse a mismatch here rather than
  // persist a case whose chip and stored selection name different models.
  const mismatch = selectionModelMismatch(model, entry.selection);
  if (mismatch) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `models[].${mismatch}`,
    );
  }
  return {
    model,
    provider: deriveProvider(entry.model, entry.provider),
    // `null` (PATCH: drop the saved selection) and absent both persist no
    // selection here; PATCH keeps existing ones for absent, see
    // `keepExistingModelSelections`.
    ...(entry.selection ? { selection: entry.selection } : {}),
  };
}

/**
 * A `models` PATCH REPLACES the array, and an entry without `selection` used to
 * erase the one the UI saved for that model (an authored `{ model, provider }`
 * has no way to say "leave the selection alone"). So an entry that OMITS
 * `selection` keeps the existing selection for the same model, and only
 * `selection: null` drops it. `selectionIfMatches` guards the carry-over: a
 * selection is never attached to a model it was not saved for.
 */
function keepExistingModelSelections(
  authored: Array<{ model: string; selection?: RequestedModelSelection | null }>,
  persisted: Array<{
    model: string;
    provider: string;
    selection?: RequestedModelSelection;
  }>,
  existing: unknown,
): Array<{
  model: string;
  provider: string;
  selection?: RequestedModelSelection;
  selectionOrigin?: "backfill";
}> {
  const existingByModel = new Map<
    string,
    { selection: RequestedModelSelection; origin?: "backfill" }
  >();
  if (Array.isArray(existing)) {
    for (const entry of existing) {
      if (!entry || !entry.selection) continue;
      // A store-once entry may carry only its selection: read its model from
      // there when the bare id is absent.
      const model = computedModelId(entry.selection, entry.model);
      if (typeof model !== "string") continue;
      const origin = selectionOriginField(entry.selectionOrigin);
      existingByModel.set(model.trim(), {
        selection: entry.selection as RequestedModelSelection,
        ...(origin ? { origin } : {}),
      });
    }
  }
  return persisted.map((entry, index) => {
    if (authored[index]?.selection !== undefined) return entry;
    const existingEntry = existingByModel.get(entry.model);
    const kept = requestedSelectionIfMatches(
      existingEntry?.selection,
      entry.model,
    );
    // The conversion marker rides with the selection it describes: kept
    // together, never one without the other.
    return kept
      ? {
          ...entry,
          selection: kept,
          ...(existingEntry?.origin
            ? { selectionOrigin: existingEntry.origin }
            : {}),
        }
      : entry;
  });
}

/**
 * The trimmed id, or a 400.
 *
 * `z.string().min(1)` accepts `"   "`, and an EXPLICIT provider makes
 * {@link deriveProvider} return without ever inspecting the model — so a
 * whitespace-only id paired with `provider: "openai"` would otherwise persist
 * as `{ model: "", provider: "openai" }`: a case that passes validation and
 * then has no model to run. Blank is rejected here rather than silently
 * normalized, because there is no id to fall back to.
 */
function requireNonBlankModelId(model: string): string {
  const id = model.trim();
  if (!id) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Model id cannot be blank.",
    );
  }
  return id;
}

function deriveProvider(model: string, explicit: string | undefined): string {
  return explicit || providerForModelId(model);
}

/**
 * Trials one hosted case may be asked to run, whichever field spells it.
 *
 * The hosted ceiling, NOT the suite-file contract's `MAX_REPETITIONS` (100).
 * Those are two different limits about two different things: a file may
 * DECLARE up to 100 repetitions, and `mcpjam cloud eval run` refuses to launch
 * more than this many against the hosted API (`HOSTED_ITERATIONS_CAP` in
 * `cli/src/lib/eval-run-file.ts`, "named, not clamped"). This route is that
 * hosted API, so it is the CLI's number that belongs here — otherwise the
 * ceiling a caller hits depends on which client they used.
 */
const HOSTED_TRIALS_PER_CASE_CAP = 10;

/**
 * The per-case policy fields only a verdict-policy-v2 suite can act on.
 *
 * Each entry names the field and what a v2 suite would do with it, so the
 * rejection below can say more than "not supported".
 */
const V2_ONLY_CASE_FIELDS = [
  ["repetitions", "the exact number of trials this case runs"],
  ["passThreshold", "the fraction of trials this case must pass"],
] as const;

/**
 * Refuse a per-case policy field the suite cannot act on.
 *
 * Both fields were accepted, forwarded, stored and echoed back by a GET on ANY
 * suite — but the backend only reads them under `verdictPolicyVersion: 2`. On
 * a suite decided by the suite-wide accuracy threshold the trial count comes
 * from `runs` raised to `minIterations`, so `repetitions` sat inert while the
 * read that echoed it back was exactly the evidence a caller used to conclude
 * it had landed.
 *
 * A 4xx naming the operation that would work is the only honest answer: the
 * alternative is storing a number the run will not use and reporting it as
 * though it will. Deliberately NOT changing the suite's criterion — that
 * re-decides every case in the suite, and it is not a side effect of editing
 * one case.
 */
function assertCasePolicyFieldsSupported(
  suite: SuiteDoc | null,
  body: { repetitions?: number; passThreshold?: number },
  label = "",
  /** What the caller's vocabulary calls the count fields, for the message. */
  names: CountFieldNames = countFieldNames(1),
): void {
  if (isEvalVerdictPolicyV2(suite?.verdictPolicyVersion)) return;
  for (const [field, meaning] of V2_ONLY_CASE_FIELDS) {
    if (body[field] === undefined) continue;
    // The body is vocabulary 1's shape whatever the caller sent; the message
    // names the field the way the caller spelled it.
    const spelled = field === "repetitions" ? names.exactCount : field;
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `${label}${spelled} sets ${meaning}, which only a per-case-graded suite reads — this suite is decided by a suite-wide accuracy threshold, where the trial count comes from ${names.floor} raised to the suite's minimumIterations. Switch the suite to per-case grading first (PATCH the suite with ${names.settingsExactCount} and settings.passThreshold), or drop ${spelled}.`,
    );
  }
}

// Public case body (create + update share this; create requires title).
// The case body is the `steps` contract (`TestStep[]`); it REPLACES the old
// `kind` / `prompt` / `turns` / `expectedToolCalls` / `renderCheck` vocabulary.
const publicCaseBodyShape = {
  judge: caseJudgeSettingsSchema.nullable().optional(),
  title: z.string().min(1).optional(),
  // Replaces the case test definition wholesale when provided. A `prompt` step
  // is a model turn; a single model-free `toolCall` step is a render-check;
  // `assert` steps (e.g. `toolCalledWith`) hold the expectations.
  steps: stepsSchema.min(1).optional(),
  expectedOutput: z.string().optional(),
  iterations: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_TRIALS_PER_CASE_CAP)
    .optional(),
  /**
   * Policy-v2 ONLY, and rejected on a legacy suite rather than stored inert —
   * see {@link assertCasePolicyFieldsSupported}.
   *
   * Capped at the same ceiling as `iterations`. It used to allow 100, the
   * suite-FILE contract's `MAX_REPETITIONS`, while the CLI refused anything
   * above 10 against this very API (`HOSTED_ITERATIONS_CAP`). Two ceilings on
   * one hosted field means the answer to "how many trials may I ask for?"
   * depended on which client asked.
   */
  repetitions: z
    .number()
    .int()
    .min(1)
    .max(HOSTED_TRIALS_PER_CASE_CAP)
    .optional(),
  /** Policy-v2 ONLY. See {@link assertCasePolicyFieldsSupported}. */
  passThreshold: z.number().min(0).max(1).optional(),
  isNegative: z.boolean().optional(),
  scenario: z.string().min(1).nullable().optional(),
  /**
   * Optional analytics label. Omitted preserves it on PATCH; `null` clears it.
   * `createCaseSchema` narrows this to the stored (string-only) form below.
   */
  intent: caseIntentUpdateSchema.optional(),
  /**
   * Authored case kind (capability | regression). Same three-way protocol as
   * `intent`: omitted preserves, `null` clears, a literal sets. Metadata plus
   * an authoring default — nothing in the runner or verdict reads it.
   */
  kind: z.enum(["capability", "regression"]).nullable().optional(),
  models: z
    .array(
      z.object({
        model: z.string().min(1),
        provider: z.string().min(1).optional(),
        /**
         * The saved model choice behind `model` (source, connection,
         * `settings.reasoningEffort`). On PATCH an entry that omits it KEEPS
         * the case's existing selection for that model; `null` drops it.
         */
        selection: requestedModelSelectionSchema.nullable().optional(),
      }),
    )
    .optional(),
  // Either vocabulary, like every other body that carries match options.
  matchOptions: matchOptionsInputSchema.nullable().optional(),
  suppressedSuiteStandardCheckIds:
    suppressedSuiteStandardCheckIdsSchema.optional(),
  checks: z
    .object({
      mode: z.enum(["inherit", "replace", "extend"]),
      list: z.array(publicCheckSchema),
    })
    .nullable()
    .optional(),
  /**
   * What the run answers when a server asks a question mid-run. The SDK's own
   * schema, so a suite file and this route accept the same replies. `null`
   * clears them on PATCH; omitted leaves them; create ignores `null`.
   */
  inputAnswers: inputAnswersSchema.nullable().optional(),
  /** What the run decides when the model calls a tool that needs approval. Same null rules as `inputAnswers`. */
  toolApprovals: toolApprovalsSchema.nullable().optional(),
  /**
   * Whether a tool call that returns an error fails the case. On unless set
   * to `false`; stored as `advancedConfig.failOnToolError`. Omitted leaves it.
   */
  failOnToolError: z.boolean().optional(),
} as const;

/**
 * The per-case IMPORT CLAIM, as the public API accepts it.
 *
 * Reused verbatim from the suite-file contract rather than restated: a claim a
 * converter can write into a YAML file is exactly a claim it can POST, and two
 * spellings of the same object is how the file loader and the API end up
 * disagreeing about whether a 512-character source key is legal.
 *
 * CLAIM-ONLY, and the closed object is the enforcement. `exact` here means
 * CONVERTER-CLAIMED exact — MCPJam has verified nothing — so the acceptance
 * side of the record (who approved, when, and why) is deliberately
 * unrepresentable in a request body: approvals are per-run decisions the
 * platform derives from the authenticated launcher, and a caller-supplied
 * `approvedBy` would file one person's approval under another's name. A body
 * that carries one is a 400, never a silently-stripped field.
 */
const publicCaseImportSchema = evalSuiteFileCaseImportSchema;

/**
 * The vocabulary-2 case body: the same fields, with the legacy floor spelled
 * `legacyIterations` (alias `runs`) instead of `iterations`. Built from the
 * vocabulary-1 shape, never re-declared — see `eval-case-vocabulary-2.ts`.
 */
const publicCaseBodyShapeV2 = caseBodyShapeV2(publicCaseBodyShape);

/** What a CREATE adds to the case body, in either vocabulary. */
const createCaseExtras = {
  /**
   * The case's DECLARED identity. Callers mint it (`mintCaseId` from
   * `@mcpjam/sdk/contract`) so the id a suite file commits is the id the
   * platform stores; when omitted, this first-party server mints one rather
   * than leaving the case without an identity.
   *
   * Create only. It is absent from `updateCaseSchema` on purpose: a case's
   * identity is not one of the fields a PATCH may edit, and accepting it there
   * would make "change this case" and "point this id at a different case" the
   * same request.
   */
  id: opaqueIdSchema.optional(),
  // A new case has nothing to clear: stored intent is a string or absent.
  intent: caseIntentSchema.optional(),
  // Likewise for kind: `null` on create has nothing to clear.
  kind: z.enum(["capability", "regression"]).optional(),
  /** The converter's claim for this case. See {@link publicCaseImportSchema}. */
  import: publicCaseImportSchema.optional(),
  /** A Markdown authoring source, or the session the case was compiled from. */
  source: caseCreateSourceSchema.optional(),
} as const;

/** What a PATCH adds to the case body, in either vocabulary. */
const updateCaseExtras = {
  accounts: runAccountsSchema.nullable().optional(),
  ...fileSyncBodyShape,
  /**
   * The converter's CLAIM about this case, or `null` to remove one.
   *
   * Omitted means unchanged; `null` means the case no longer carries a claim.
   * The two are different requests and a PATCH that conflated them would erase
   * provenance on every unrelated edit.
   */
  import: z.union([publicCaseImportSchema, z.null()]).optional(),
} as const;

const createCaseSchema = z.strictObject({
  ...publicCaseBodyShape,
  ...createCaseExtras,
});
const updateCaseSchema = z.strictObject({
  ...publicCaseBodyShape,
  ...updateCaseExtras,
});

/**
 * A case inside a `POST …/cases/batch` body. Same shape as a single create —
 * the batch surface is the single surface repeated, not a second contract.
 */
const batchCaseSchema = createCaseSchema;

/**
 * The single-create REQUEST: a case body plus the sync marker.
 *
 * The marker is on the request, never on `batchCaseSchema`. A batch is one
 * write to one suite, so one marker covers it; a per-item marker would invite
 * a batch whose items disagreed about which suite is being synced.
 */
const createCaseRequestSchema = createCaseSchema.extend(fileSyncBodyShape);

/** The batch envelope around one item schema, so both vocabularies share it. */
function casesBatchSchema<Item extends z.ZodTypeAny>(item: Item) {
  return z.strictObject({
    ...fileSyncBodyShape,
    cases: z
      .array(item)
      .min(1, "cases must contain at least one case.")
      .max(
        MAX_CASES_PER_BATCH,
        `cases accepts at most ${MAX_CASES_PER_BATCH} entries per call; split larger writes into chunks.`,
      ),
    /**
     * `block` (default) refuses a case whose definition already exists in the
     * suite. Left as a plain string so an unrecognized value COERCES to `block`
     * and reports the coercion, exactly as the platform does — validating it to
     * an enum here would turn a typo into a rejected batch and hide the
     * platform's own audit field.
     */
    duplicatePolicy: z.string().optional(),
    overrideReason: z.string().optional(),
  });
}

const createCasesBatchSchema = casesBatchSchema(batchCaseSchema);

/**
 * The vocabulary-2 twins. Same extras, the vocabulary-2 body, plus the
 * both-spellings refusal — and nothing else, so the only way the two
 * vocabularies can differ is the spelling table they are built from.
 */
const createCaseSchemaV2 = z.strictObject({
  ...publicCaseBodyShapeV2,
  ...createCaseExtras,
});
const updateCaseSchemaV2 = z
  .strictObject({
    ...publicCaseBodyShapeV2,
    ...updateCaseExtras,
  })
  .superRefine(refineCaseBodyV2);
const createCaseRequestSchemaV2 = createCaseSchemaV2
  .extend(fileSyncBodyShape)
  .superRefine(refineCaseBodyV2);
const createCasesBatchSchemaV2 = casesBatchSchema(
  createCaseSchemaV2.superRefine(refineCaseBodyV2),
);

/**
 * Parse a case write in the caller's vocabulary and hand back VOCABULARY 1's
 * shape, so everything downstream — the policy guard, `buildCaseMutationArgs`
 * (and its role normalization), the Convex call — has exactly one body shape
 * to read. The fold is presence-based and forwards nothing the body did not
 * name.
 *
 * The casts name what the fold guarantees: a vocabulary-2 body with its floor
 * folded back under `iterations` IS the vocabulary-1 body, and the compiler
 * cannot see that across the generic.
 */
function parseCreateCaseBody(
  c: Context,
  raw: unknown,
): z.infer<typeof createCaseRequestSchema> {
  if (vocabularyOf(c) === 1) {
    return parseWithSchema(createCaseRequestSchema, raw);
  }
  return foldCaseBodyV2ToV1(parseWithSchema(createCaseRequestSchemaV2, raw), {
    forCreate: true,
  }) as z.infer<typeof createCaseRequestSchema>;
}

function parseUpdateCaseBody(
  c: Context,
  raw: unknown,
): z.infer<typeof updateCaseSchema> {
  if (vocabularyOf(c) === 1) {
    return parseWithSchema(updateCaseSchema, raw);
  }
  return foldCaseBodyV2ToV1(parseWithSchema(updateCaseSchemaV2, raw), {
    forCreate: false,
  }) as z.infer<typeof updateCaseSchema>;
}

function parseCreateCasesBatchBody(
  c: Context,
  raw: unknown,
): z.infer<typeof createCasesBatchSchema> {
  if (vocabularyOf(c) === 1) {
    return parseWithSchema(createCasesBatchSchema, raw);
  }
  const parsed = parseWithSchema(createCasesBatchSchemaV2, raw);
  return {
    ...parsed,
    cases: parsed.cases.map((item) =>
      foldCaseBodyV2ToV1(item, { forCreate: true }),
    ),
  } as z.infer<typeof createCasesBatchSchema>;
}

/**
 * One case in the caller's vocabulary: `toCaseDto` projects the VALUES (the
 * policy role), then the field spellings are renamed on top — one pipeline,
 * in that order. `vocabularyOf` has already appended `Vary`.
 */
function caseResource(c: Context, doc: CaseDoc, status = 200) {
  const vocabulary = vocabularyOf(c);
  return v1Resource(
    c,
    projectCaseDto(toCaseDto(doc, vocabulary), vocabulary),
    status,
  );
}

/**
 * The vocabulary-1 `settings` object of a suite PATCH, as a shape so the
 * vocabulary-2 twin can be built from it (see `eval-case-vocabulary-2.ts`).
 */
const suiteSettingsShape = {
  /**
   * Authored execution budgets — the clocks this suite's runs are bounded by.
   *
   * The canonical schema from `@mcpjam/sdk/contract` rather than a restatement
   * of it: its `max` on each field IS the platform ceiling, so a value the
   * platform could never run is refused by parsing, before the ladder ever
   * sees it. A second copy here would be a second place for the ceilings to
   * drift from §3.2.
   *
   * `null` clears back to the platform defaults, matching `minimumIterations`
   * below and the backend's own `executionBudgets: null` contract — an omitted
   * field leaves the stored value alone, which is not the same thing.
   */
  executionBudgets: evalExecutionBudgetsSchema.nullable().optional(),
  minimumAccuracy: z.number().min(0).max(100).optional(),
  // Suite-level FLOOR on per-case iterations: every case runs at least
  // this many times (`max(case.iterations, minimumIterations)`). `null`
  // clears it — the platform's `minIterations` has exactly that contract,
  // so the public field does not invent a second way to say "no floor".
  minimumIterations: z
    .union([z.number().int().min(1).max(10), z.null()])
    .optional(),
  matchOptions: matchOptionsInputSchema.nullable().optional(),
  checks: z.array(publicCheckSchema).nullable().optional(),
  judge: z
    .object({
      enabled: z.boolean().optional(),
      model: judgeModelIdSchema.optional(),
      // The flag the grader actually gates on. Without it a suite can be
      // `enabled` forever and never grade a run.
      autoRun: z.boolean().optional(),
      threshold: z.number().min(0).max(1).optional(),
      /**
       * Whether the judge's verdict may DECIDE a run, or only describe it.
       *
       * A WIRE ADDITION. `updateEvalSuiteInput.settings.judge.role` has
       * been sent by the SDK since the judge gate shipped, and this schema
       * had no `role` key — so zod stripped it and the handler forwarded
       * enabled/model/autoRun/threshold/severity/rubric only. Authoring a
       * judge role over the API, over MCP or from the CLI did nothing at
       * all, silently, and no test covered it.
       *
       * `required` is the canonical spelling and `gating` its legacy one;
       * under vocabulary 1 only `gating` is accepted, because that is what
       * today's contract takes. This only makes the field reach the platform,
       * which stores it.
       */
      role: z.enum(["advisory", "gating", "required"]).optional(),
      /**
       * Presentation severity on the goal-completion slot. Legal only
       * with an advisory role; the platform refuses it beside gating.
       */
      severity: z.literal("warn").optional(),
      /**
       * Reserved C1 slot. Accepted here only so a write is an explicit
       * 400 rather than a silent strip — groundedness is not authorable
       * while execution is unwired.
       */
      groundedness: z.unknown().optional(),
      /**
       * App-only on day one (see the `judgeRubricChecks` manifest row).
       * Accepted here for the same reason as `groundedness`: a caller who
       * sends it gets a 400 naming the field, never a silent strip.
       */
      rubricChecks: z.unknown().optional(),
      // The suite's own grading criteria, handed to the judge alongside
      // each case's expected output. `null` CLEARS them; an empty array is
      // refused because a rubric that asks nothing is not the absence of
      // one — it still changes what the judge was asked. The limits mirror
      // the platform's own so a rejection arrives before the write rather
      // than taking the settings beside it down with it.
      rubric: judgeRubricSchema.nullable().optional(),
    })
    .superRefine((judge, ctx) => {
      if (judge.groundedness !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groundedness"],
          message:
            "settings.judge.groundedness cannot be written while groundedness execution is not wired.",
        });
      }
      if (judge.rubricChecks !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rubricChecks"],
          message:
            "settings.judge.rubricChecks is authored in the app only; the criteria it grades are settings.judge.rubric.",
        });
      }
    })
    .optional(),
  // ── The v2 verdict policy ────────────────────────────────────────────
  //
  // Same shapes the suite FILE declares them in (`syncFileOwnedSuiteSchema`
  // above, and `evalSuiteFileValiditySchema` in the contract), because they
  // describe the same stored object. A caller that read a suite file and a
  // caller that read this API must be able to send each other's values.
  //
  // FRACTIONS, not percents. `passThreshold: 0.8` is eighty percent, and
  // the legacy `minimumAccuracy: 80` is the same number in the other unit
  // — which is exactly why the two cannot be sent together (see the
  // refinement below). Nothing on this path divides by 100.
  repetitions: z.number().int().min(1).max(100).optional(),
  passThreshold: z.number().min(0).max(1).optional(),
  validity: z
    .object({
      minEligibleTrials: z.number().int().min(1).optional(),
      minCompletionRate: z.number().min(0).max(1).optional(),
      maxEvaluatorErrorRate: z.number().min(0).max(1).optional(),
    })
    .strict()
    .optional(),
  // Live quality-gate policy. `null` CLEARS it. Comparative conditions
  // require a baseline; `previous_completed` is reserved until a later
  // capability advertises it. See the top-level refine for the required
  // revision precondition and reason.
  qualityGate: z.union([suiteGatePolicySchema, z.null()]).optional(),
  // EFTW-90. `null` clears; an omitted field is left alone.
  codeEvaluators: codeEvaluatorsSchema.nullable().optional(),
  scripts: suiteScriptsSchema.nullable().optional(),
  grading: suiteGradingSchema.nullable().optional(),
} as const;

/**
 * The two policies are alternatives, not layers. A body carrying both a
 * percent and a fraction is a caller who believes one of them will be ignored,
 * and whichever one we picked would be wrong for half of them. Runs on
 * vocabulary 1's shape; the vocabulary-2 schema folds before calling it.
 */
function legacyVersusV2Refine(
  settings: {
    minimumAccuracy?: number;
    repetitions?: number;
    passThreshold?: number;
    validity?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  // The two policies are alternatives, not layers. A body carrying both a
  // percent and a fraction is a caller who believes one of them will be
  // ignored, and whichever one we picked would be wrong for half of them.
  const v2Fields = [
    settings.repetitions,
    settings.passThreshold,
    settings.validity,
  ];
  if (
    settings.minimumAccuracy !== undefined &&
    v2Fields.some((value) => value !== undefined)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["minimumAccuracy"],
      message:
        "settings.minimumAccuracy is the suite-wide accuracy threshold; this suite is graded per case, so send settings.passThreshold (a fraction).",
    });
  }
}

const suiteSettingsSchema = z
  .object(suiteSettingsShape)
  .superRefine(legacyVersusV2Refine);

/** Vocabulary 2: `defaultAssertions` and `iterations`, folded before the policy refine. */
const suiteSettingsSchemaV2 = z
  .object(suiteSettingsShapeV2(suiteSettingsShape))
  .superRefine((settings, ctx) => {
    refineSuiteSettingsV2(settings, ctx);
    legacyVersusV2Refine(foldSuiteSettingsV2ToV1(settings), ctx);
  });

/**
 * Exported for the settings-parity test
 * (`__tests__/eval-suite-settings-parity.test.ts`), which asserts that every
 * settings-sheet row the shared manifest marks `api:` is genuinely accepted
 * here. Nothing else should import it — the route is the only writer.
 */
const updateSuiteShape = {
  accounts: runAccountsSchema.nullable().optional(),
  ...fileSyncBodyShape,
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  // The LEGACY server bag (kept as rollback/compat data). Unrelated to
  // `environmentIds` below, which is the project-environment attachment list.
  environment: z
    .object({
      // Optional so a caller can set the computer image WITHOUT restating the
      // server list. Omitting it preserves the suite's current servers (and
      // their bindings) rather than clearing them.
      servers: z.array(z.string().min(1)).optional(),
      // Sandbox-image name or id; `null` clears the pin (runs fall back to the
      // provider's default base image). Enumerate the choices with
      // `list_sandbox_images`.
      computerEnvironment: z.union([z.string().min(1), z.null()]).optional(),
    })
    .optional(),
  // Project-environment attachments, in attach order: a non-empty array
  // sets/replaces, `null` clears (reverts the suite to legacy config), and `[]`
  // is rejected rather than silently treated as a clear — mirroring the
  // `testSuites:setSuiteEnvironments` contract exactly, so the API can't grow a
  // second, subtly different meaning for the same value.
  environmentIds: z
    .union([
      z
        .array(z.string().min(1))
        .min(
          1,
          "environmentIds must be non-empty — pass null to clear the suite's environments.",
        ),
      z.null(),
    ])
    .optional(),
  executionConfig: z
    .object({
      model: z.string().min(1).optional(),
      systemPrompt: z.string().optional(),
      temperature: z.number().optional(),
      /**
       * The saved model choice (source, connection,
       * `settings.reasoningEffort`). Must be FOR `model` when both are sent;
       * sent alone it pins its own model. `null` clears it. A bare `model`
       * change on a suite that has a selection for a DIFFERENT model drops
       * that selection (it was never validated for the new model).
       */
      modelSelection: requestedModelSelectionSchema.nullable().optional(),
    })
    .superRefine((value, ctx) => {
      const mismatch = selectionModelMismatch(value.model, value.modelSelection);
      if (mismatch) {
        ctx.addIssue({
          code: "custom",
          path: ["modelSelection"],
          message: mismatch,
        });
      }
    })
    .optional(),
  hosts: z
    .array(
      z.object({
        host: z.string().min(1),
        servers: z.array(z.string().min(1)).optional(),
      }),
    )
    .optional(),
  settings: suiteSettingsSchema.optional(),
  /**
   * The suite revision this edit was composed against.
   *
   * Optional, and omitting it means "apply regardless" — the same
   * last-write-wins this route has always had. Supplying it turns the PATCH
   * into a compare-and-set: a suite someone else edited in between is refused
   * with 409 having changed NOTHING, rather than applying half a caller's
   * intent over a document it no longer describes. Read the current number
   * from `revisionNumber` on the suite detail.
   */
  expectedRevisionNumber: z.number().int().min(0).optional(),
  /**
   * Why this edit is being made. Required (nonblank, ≤500) whenever
   * `settings.qualityGate` is present — the same rule the platform enforces
   * on `applySuiteSettings`. Omitted for every other field.
   */
  revisionNote: z.string().max(500).optional(),
} as const;

function updateSuiteRefine(
  body: {
    settings?: { qualityGate?: unknown } | undefined;
    expectedRevisionNumber?: number;
    revisionNote?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (body.settings?.qualityGate === undefined) return;
  if (body.expectedRevisionNumber === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["expectedRevisionNumber"],
      message:
        "expectedRevisionNumber is required when settings.qualityGate is present.",
    });
  }
  const note = body.revisionNote?.trim() ?? "";
  if (note.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["revisionNote"],
      message: "revisionNote is required when settings.qualityGate is present.",
    });
  }
  if (body.settings.qualityGate !== null) {
    const parsed = parseSuiteGatePolicyForAuthoring(body.settings.qualityGate);
    if (!parsed.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["settings", "qualityGate"],
        message: parsed.message,
      });
    }
  }
}

export const updateSuiteSchema = z
  .strictObject(updateSuiteShape)
  .superRefine(updateSuiteRefine);

/** The vocabulary-2 twin: the same body with the vocabulary-2 settings object. */
const updateSuiteSchemaV2 = z
  .strictObject({
    ...updateSuiteShape,
    settings: suiteSettingsSchemaV2.optional(),
  })
  .superRefine(updateSuiteRefine);

/**
 * Parse a suite PATCH in the caller's vocabulary and hand back vocabulary 1's
 * shape, so the write path below — main's role normalization included — has
 * one settings object to read.
 */
function parseUpdateSuiteBody(
  c: Context,
  raw: unknown,
): z.infer<typeof updateSuiteSchema> {
  if (vocabularyOf(c) === 1) {
    return parseWithSchema(updateSuiteSchema, raw);
  }
  const parsed = parseWithSchema(updateSuiteSchemaV2, raw);
  return {
    ...parsed,
    ...(parsed.settings
      ? { settings: foldSuiteSettingsV2ToV1(parsed.settings) }
      : {}),
  } as z.infer<typeof updateSuiteSchema>;
}

/**
 * One suite detail in the caller's vocabulary: `readSuiteDetail` has already
 * projected the VALUES (the roles) for it, and the field spellings are
 * renamed on top. `vocabularyOf` has already appended `Vary`.
 */
function suiteResource(
  c: Context,
  detail: Awaited<ReturnType<typeof readSuiteDetail>>,
) {
  return v1Resource(c, projectSuiteDetailDto(detail, vocabularyOf(c)));
}

/**
 * Body for `POST …/eval-runs/:runId/judge`. STRICT: this endpoint spends, so an
 * unknown or mistyped key is a 400 rather than a silently-ignored field that
 * bills anyway.
 *
 * `enable` is the per-RUN answer to "grade this?", not a suite edit. Grading
 * resolves from the run's config snapshot, pinned when the run was created, so
 * a run recorded while the judge was off cannot be rescued by turning the judge
 * on for the suite — `enable: true` is what grades it, and it touches nothing
 * beyond this run. Requires a platform new enough to accept the field; older
 * deployments refuse the override rather than grading with the judge off.
 */
const requestRunJudgeSchema = z
  .object({
    scope: z.enum(["all", "failed"]).optional(),
    /** Re-grade a run that already has a result. */
    force: z.boolean().optional(),
    enable: z.boolean().optional(),
    /**
     * Judge model for THIS run only. Normalized beside the selection by
     * `judgeRunOverride`: only a hosted judge's `mcpjam/` spelling changes.
     */
    model: judgeModelIdInputSchema.optional(),
    /**
     * The judge's full selection for THIS run only (source, connection,
     * reasoning effort). Must name `model` when both are sent; sent alone it
     * names the judge model. A hosted or an organization (BYOK) selection;
     * the backend refuses local and stored-legacy judges, and a picked hosted
     * judge when the organization requires its own provider keys.
     */
    modelSelection: modelSelectionSchema.optional(),
    /** Pass threshold for THIS run only, 0–1. */
    threshold: z.number().min(0).max(1).optional(),
  })
  .strict();

const scheduleSchema = z.strictObject({
  ...fileSyncBodyShape,
  enabled: z.boolean(),
  intervalMinutes: z.number().int().min(5).max(10080).optional(),
  // A schedule fires exactly ONE run, so an environment-based suite must pin
  // exactly one of its attached environments. Omitted on a single-environment
  // suite means that environment; omitted on a multi-environment suite is a
  // 400. Only meaningful when enabling — see the handler.
  environmentId: z.string().min(1).optional(),
});

/**
 * Duplicate handling for a commit. Empty is the whole body for generation,
 * which has no policy to express, so every field is optional.
 */
const commitAuthoringJobSchema = z
  .object({
    duplicatePolicy: z.enum(["block", "warn", "create_anyway"]).optional(),
    overrideReason: z.string().min(1).optional(),
  })
  .strict();

/** The API's document ceiling. Matches the app's Markdown upload and the backend. */
const MAX_IMPORT_DOCUMENT_BYTES = 100 * 1024;

const importCasesSchema = z
  .object({
    content: z
      .string()
      .min(1)
      .refine(
        (value) =>
          new TextEncoder().encode(value).length <= MAX_IMPORT_DOCUMENT_BYTES,
        "Split the document into files of at most 100 KiB.",
      ),
    // Recorded on each case's provenance. Optional because a caller that
    // pasted a document has no file to name; the route names it by format.
    fileName: z.string().min(1).max(255).optional(),
    servers: z.array(z.string().min(1)).optional(),
    environmentId: z.string().min(1).optional(),
    caseModels: z
      .array(
        z.object({
          model: z.string().min(1),
          provider: z.string().min(1).optional(),
        }),
      )
      .optional(),
    // Applied when the cases are written, not when the job starts — the
    // authoring step does not know yet which drafts will survive review.
    duplicatePolicy: z.enum(["block", "warn", "create_anyway"]).optional(),
    overrideReason: z.string().min(1).optional(),
    idempotencyKey: z.string().min(1).max(256).optional(),
  })
  .strict()
  .refine((body) => !body.environmentId || (body.servers?.length ?? 0) === 0, {
    message:
      "environmentId and servers are mutually exclusive — an environment supplies its own closed server set.",
  });

const generateCasesSchema = z
  .object({
    mode: z.enum(["normal", "negative"]).optional(),
    servers: z.array(z.string().min(1)).optional(),
    // Discover tools from this attached environment's closed server set instead
    // of the suite's saved selection, so generated cases are written against
    // the tools the suite's runs will actually see.
    environmentId: z.string().min(1).optional(),
    caseModels: z
      .array(
        z.object({
          model: z.string().min(1),
          provider: z.string().min(1).optional(),
        }),
      )
      .optional(),
    // Per-bucket case counts. Omitted buckets inherit the default mix; the
    // backend bounds each bucket and the total. `caseMix` supersedes `mode`.
    caseMix: z
      .object({
        simple: z.number().int().min(0).max(10).optional(),
        multiTool: z.number().int().min(0).max(10).optional(),
        multiTurn: z.number().int().min(0).max(10).optional(),
        complex: z.number().int().min(0).max(10).optional(),
        negative: z.number().int().min(0).max(10).optional(),
      })
      .optional(),
    // Condition the generated cases on a realistic range of user styles so the
    // queries read like different users wrote them.
    varyUserStyles: z.boolean().optional(),
    // Body channel for the idempotency key, matching `run_eval_suite` and
    // `run_eval_case` — the two closest siblings, which also spend. The agent
    // surfaces set the prefixed header and win the merge below; every other
    // caller can reach the ledger from here without controlling headers at
    // all, which is what the CLI, the MCP plugin, and direct SDK callers
    // could not do before.
    idempotencyKey: z.string().min(1).max(256).optional(),
  })
  // STRICT on the object, before the refinement: ZodEffects has no `.strict()`.
  .strict()
  // Same mutual exclusion the run-create schema enforces: an environment's
  // closed server set is the point, so a `servers` override alongside it would
  // have to be silently dropped.
  .refine((body) => !body.environmentId || (body.servers?.length ?? 0) === 0, {
    message:
      "environmentId and servers are mutually exclusive — an environment supplies its own closed server set.",
  });

/**
 * Build createTestCase / updateTestCase mutation args from the public case
 * body. `defaultModels` (resolved from the suite when the body omits models)
 * is only used for create — update leaves models untouched when omitted.
 */
/**
 * The case body either write path may hand to {@link buildCaseMutationArgs}.
 *
 * Create's `import` is a claim; PATCH's is a claim OR `null` (remove it), so
 * the two schemas do not infer to one type. Widened here rather than casting at
 * the PATCH call site, which would lose exactly the `null` this has to carry.
 */
type CaseMutationBody = Omit<
  z.infer<typeof createCaseSchema>,
  "import" | "intent" | "kind"
> & {
  import?: z.infer<typeof publicCaseImportSchema> | null;
  intent?: z.infer<typeof caseIntentUpdateSchema>;
  kind?: "capability" | "regression" | null;
};

function buildCaseMutationArgs(
  body: CaseMutationBody,
  opts: {
    forCreate: boolean;
    defaultModels?: Array<{ model: string; provider: string }>;
    /** The persisted case's caseType, so a kind-less PATCH keeps its kind. */
    existingCaseType?: string;
    /**
     * The persisted case's `steps`, so a step-native render-check row (a single
     * model-free `toolCall` step) created WITHOUT a legacy `caseType` is still
     * recognized as render-check — otherwise a same-kind PATCH is wrongly
     * rejected as an immutable kind change.
     */
    existingSteps?: unknown;
    /** The persisted case's match options, to merge a partial PATCH onto. */
    existingMatchOptions?: unknown;
    /** The persisted case's `models`, so a PATCH keeps their selections. */
    existingModels?: unknown;
    /** The persisted case's probeConfig, to merge a partial renderCheck PATCH onto. */
    existingProbeConfig?: any;
    /** The persisted case's advancedConfig, so a PATCH keeps its other settings. */
    existingAdvancedConfig?: Record<string, unknown>;
    /**
     * What the request negotiated. Defaults to 1 — today's contract — so a
     * caller that forgets to thread it gets the conservative behaviour rather
     * than a silently widened one.
     */
    vocabulary?: EvalVocabulary;
  },
): Record<string, unknown> {
  const vocabulary = opts.vocabulary ?? 1;
  const args: Record<string, unknown> = {};
  let isModelFreeStepsCase = false;
  // The public field is `id` (what a caller reads back on the case DTO); the
  // storage argument is `caseId`, which lands in `declaredCaseId`. It is never
  // the `caseKey` — that stays the platform's own random `ui_*` storage key.
  // Only create carries one; `updateCaseSchema` has no `id` to forward.
  if ("id" in body && body.id !== undefined) args.caseId = body.id;
  if (body.title !== undefined) args.title = body.title;
  if (body.iterations !== undefined) args.runs = body.iterations;
  if (body.repetitions !== undefined) args.repetitions = body.repetitions;
  if (body.passThreshold !== undefined) args.passThreshold = body.passThreshold;
  if (body.isNegative !== undefined) args.isNegativeTest = body.isNegative;
  if (body.scenario !== undefined) args.scenario = body.scenario;
  // Definedness is the three-way intent protocol: omit = preserve; null =
  // clear; string = set. Never use a truthiness check here: it would collapse
  // the explicit clear into omission before Convex can apply it.
  if (body.intent !== undefined) args.intent = body.intent;
  // Same definedness rule as intent: `null` must reach Convex as the clear.
  if (body.kind !== undefined) args.kind = body.kind;
  if (body.expectedOutput !== undefined)
    args.expectedOutput = body.expectedOutput;
  if (body.judge !== undefined)
    args.judgeConfigOverride =
      body.judge === null
        ? opts.forCreate
          ? undefined
          : null
        : { goalCompletion: body.judge };

  // The case body is the `steps` contract. Project it onto the internal case
  // fields. The derived model-free or prompt kind is immutable after
  // create — updateTestCase doesn't accept caseType,
  // so reject a real change on update and never forward caseType there.
  if (body.steps !== undefined) {
    const steps = normalizeStepRolesForVocabulary(
      withImplicitRenderAssertForSingleToolCall(body.steps as TestStep[]),
      vocabulary,
      "steps",
    ) as TestStep[];
    args.steps = steps;
    const derived = stepsToInternalCaseFields(steps);
    isModelFreeStepsCase = isModelFree(steps);
    const derivedKind = isModelFreeStepsCase ? "render-check" : "prompt";
    // Recognize the persisted kind from EITHER the legacy `caseType` OR the
    // shape of the stored `steps` (a model-free case is render-check), so
    // step-native render-checks without a `caseType` aren't misread as prompt.
    const existingIsRenderCheck =
      opts.existingCaseType === "widget_probe" ||
      isModelFree(normalizeSteps(opts.existingSteps));
    const existingKind = existingIsRenderCheck ? "render-check" : "prompt";

    if (!opts.forCreate && derivedKind !== existingKind) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `Case kind is immutable (this case is "${existingKind}"); create a new case to change it.`,
      );
    }

    if (derived.caseType === "widget_probe") {
      args.query = "";
    } else {
      args.query = derived.query;
      if (derived.expectedToolCalls !== undefined) {
        args.expectedToolCalls = derived.expectedToolCalls;
      }
    }
  }

  if (body.models !== undefined) {
    const persisted = body.models.map(toPersistedModelEntry);
    args.models = opts.forCreate
      ? persisted
      : keepExistingModelSelections(body.models, persisted, opts.existingModels);
  } else if (opts.forCreate) {
    args.models = isModelFreeStepsCase ? [] : (opts.defaultModels ?? []);
  }

  // On create, a null override is meaningless (nothing to clear) — omit it so
  // the create mutation, which doesn't accept null, never sees it.
  if (
    body.matchOptions !== undefined &&
    !(opts.forCreate && body.matchOptions === null)
  )
    args.matchOptions =
      body.matchOptions === null
        ? null
        : // Create sets a fresh override from the provided fields; update merges
          // the partial patch onto the case's existing override so unmentioned
          // fields aren't reset.
          opts.forCreate
          ? toInternalMatchOptions(body.matchOptions)
          : mergeMatchOptions(opts.existingMatchOptions, body.matchOptions);
  if (body.suppressedSuiteStandardCheckIds !== undefined)
    args.suppressedSuiteStandardCheckIds = body.suppressedSuiteStandardCheckIds;
  // The backend's create item takes the list or nothing; only update clears.
  if (
    body.inputAnswers !== undefined &&
    !(opts.forCreate && body.inputAnswers === null)
  )
    args.inputAnswers = body.inputAnswers;
  if (
    body.toolApprovals !== undefined &&
    !(opts.forCreate && body.toolApprovals === null)
  )
    args.toolApprovals = body.toolApprovals;
  if (body.checks !== undefined && !(opts.forCreate && body.checks === null))
    args.predicates =
      body.checks === null
        ? null
        : {
            mode: body.checks.mode,
            // Refuse a spelling this request did not negotiate, and put an
            // accepted one into its storage form — BEFORE Convex hashes the
            // authored request signature, so the two spellings of one case do
            // not mint two signatures.
            list: normalizeCheckRolesForVocabulary(
              body.checks.list,
              vocabulary,
              "checks.list",
            ),
          };

  // The import CLAIM, forwarded by name.
  //
  // Explicit rather than spread through, because `args` is built key by key
  // from a strict schema: a field nobody names here never reaches Convex, and
  // "the claim silently didn't persist" is indistinguishable from "the case was
  // authored natively" once the write has landed.
  //
  // `null` is a real value on PATCH (remove the claim) and is unrepresentable
  // on create, where `createCaseSchema` rejects it before this runs — so
  // `undefined` is the only "leave it alone", exactly as the mutation reads it.
  if (body.import !== undefined) args.import = body.import;
  if (opts.forCreate && body.source !== undefined) args.source = body.source;
  if (body.failOnToolError !== undefined) {
    // An update that leaves nothing sends `{}`: an absent advancedConfig
    // reads as "leave it", which would keep a stored `false`.
    args.advancedConfig =
      withFailOnToolError(opts.existingAdvancedConfig, body.failOnToolError) ??
      (opts.forCreate ? undefined : {});
    if (args.advancedConfig === undefined) delete args.advancedConfig;
  }

  return args;
}

/**
 * Assert a case body can be CREATED, and hand back its narrowed title.
 *
 * `steps` is optional on the shared case shape so PATCH can be a partial
 * update, but a create must carry the steps-first contract — otherwise the case
 * is persisted with no executable steps. Shared by the single and batch routes
 * so the two cannot disagree about what "creatable" means; `label` names the
 * offending case when one call carries many.
 */
function assertCreatableCase(
  body: { title?: string; steps?: unknown },
  label = "",
): string {
  if (!body.title) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `${label}title is required.`,
    );
  }
  if (!Array.isArray(body.steps) || body.steps.length === 0) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `${label}steps is required and must be a non-empty array when creating a case.`,
    );
  }
  return body.title;
}

/**
 * Turn one batch item's failure into the v1 error a single-case caller expects.
 *
 * The batch mutation reports per-item problems as data rather than throwing, so
 * a caller that authored exactly one case would otherwise get a 201 carrying a
 * failure. Identity and duplicate collisions are 409 (the request was
 * well-formed; the suite is not in a state that accepts it); everything else is
 * the caller's payload, so 400.
 */
function caseBatchFailureToWebError(
  entry: CaseBatchFailedEntry,
): WebRouteError {
  const conflict =
    entry.code === "DUPLICATE_CASE_ID" ||
    entry.code === "DUPLICATE_IDEMPOTENCY_KEY" ||
    entry.code === "IDEMPOTENCY_CONFLICT" ||
    entry.code === "DUPLICATE_CONTENT";
  return new WebRouteError(
    conflict ? 409 : 400,
    conflict ? ErrorCode.CONFLICT : ErrorCode.VALIDATION_ERROR,
    entry.message,
    // The stable code is what a program branches on; the message is prose and
    // may be reworded.
    { reason: entry.code },
  );
}

/**
 * Map an error thrown by a Convex suite/case write mutation onto a v1 error.
 * Convex surfaces validation failures as plain Errors; the common cases (not
 * found / unauthorized, and the suite/case invariant guards like "Positive
 * test cases must include at least one assertion") are caller mistakes (404 /
 * 400), not 500s.
 */
function translateConvexWriteError(
  error: unknown,
  /**
   * What the CALLER was writing, for the one refusal that names a feature.
   * The translator is shared by seventeen call sites — suite create/update,
   * environments, hosts, schedules, comparisons, case writes — so a missing
   * Convex function must not report every one of them as a quality-gate
   * limitation.
   */
  feature = "these eval settings writes",
): WebRouteError {
  // The revision precondition, before the generic mapping.
  //
  // The shared translator maps `code === "CONFLICT"` to a 409, and the suite
  // precondition does not spell its refusal that way — it throws
  // `EVAL_SUITE_REVISION_CONFLICT` with the numbers attached. Left to the
  // generic path it fell through to the 500 fallback, which told a caller who
  // supplied a correct precondition that the platform had broken rather than
  // that their draft was stale. Reported here with the CURRENT number, because
  // "reload and retry" is only actionable if the caller learns what to retry
  // against.
  if (isConvexFunctionMissing(error)) {
    return convexFunctionUnavailableError(
      `This MCPJam deployment does not serve ${feature}.`,
    );
  }
  // A failure Convex's HTTP layer answered before the mutation ran reads by
  // its status: the shared translator below reads an expired token's
  // "Unauthorized" as a refusal (404) and a proxy's 500 as our own.
  const statusError = translateConvexStatusError(error, {
    scope: "v1.evals",
    notFoundMessage: "Resource not found",
  });
  if (statusError) return statusError;
  const data = (error as { data?: unknown } | null | undefined)?.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const code = (data as { code?: unknown }).code;
    const message = (data as { message?: unknown }).message;
    const prose = typeof message === "string" ? message : undefined;
    if (code === "EVAL_GATE_POLICY_FORBIDDEN") {
      return new WebRouteError(
        403,
        ErrorCode.FORBIDDEN,
        prose ??
          "You do not have permission to change the quality-gate policy.",
      );
    }
    if (
      code === "EVAL_GATE_POLICY_REASON_REQUIRED" ||
      code === "EVAL_GATE_POLICY_INVALID" ||
      code === "EVAL_GATE_POLICY_UNSUPPORTED" ||
      code === "EVAL_GATE_POLICY_BASELINE_INVALID"
    ) {
      return new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        prose ?? "Quality-gate policy was refused.",
      );
    }
  }
  if (
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    (data as { code?: unknown }).code === "EVAL_SUITE_REVISION_CONFLICT"
  ) {
    const current = (data as { current?: unknown }).current;
    return new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      typeof current === "number"
        ? `This suite changed since you loaded it (current revision ${current}).`
        : "This suite changed since you loaded it.",
      typeof current === "number"
        ? { currentRevisionNumber: current }
        : undefined,
    );
  }
  return translateConvexError(error, {
    resource: "Resource",
    // Eval writes span suites, cases, runs and schedules, and Convex collapses
    // "missing" and "not visible to you" into one error — naming the specific
    // resource would leak which link in that chain the caller cannot see.
    notFoundMessage: "Resource not found",
    fallbackMessage: "Eval write rejected by the platform",
  });
}

/**
 * Resolve public host attachments (`{ host, servers? }`) to the internal
 * `{ namedHostId, selectedServerIds? }` shape. Host names resolve via the
 * project's host catalog; per-host server names resolve against the suite's
 * own environment bindings (no live connection, no extra catalog query).
 */
/**
 * Resolve a sandbox-image selector (name or id) to the `computerEnvironments`
 * row a suite's eval runs boot from.
 *
 * Name-or-id, matching every other selector on this surface — an agent that
 * just read `list_sandbox_images` has the name in hand, and making it round
 * trip for an id would be the only place we ask that. Ambiguous names are a
 * 400 rather than a silent first-match: two images called "playwright" is a
 * situation only the caller can resolve.
 *
 * Returns the row so callers can report the resolved NAME back — a caller must
 * be able to echo what it just set without a second read.
 */
async function resolveComputerEnvironment(
  readClient: ReturnType<typeof createConvexClient>,
  projectId: string,
  selector: string,
): Promise<{ id: string; name: string }> {
  const trimmed = selector.trim();
  requireProjectIdShape(projectId);
  let rows: any[] | null | undefined;
  try {
    rows = await readClient.query(
      "computerEnvironments:listEnvironments" as any,
      { projectId },
    );
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  const list = rows ?? [];
  const byId = list.find((row: any) => String(row.environmentId) === trimmed);
  if (byId) {
    return { id: String(byId.environmentId), name: String(byId.name ?? "") };
  }
  const matches = list.filter(
    (row: any) =>
      String(row.name ?? "").toLocaleLowerCase() ===
      trimmed.toLocaleLowerCase(),
  );
  if (matches.length > 1) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `Computer image name "${trimmed}" is ambiguous; use the image id.`,
    );
  }
  if (matches.length === 0) {
    // Enumerate the real choices: a typo is then one round trip to fix rather
    // than a bare not-found, and the picker's contents are not otherwise
    // visible from a shell.
    const available = list
      .map((row: any) => `${row.name} (id: ${row.environmentId})`)
      .join(", ");
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      `Computer image "${trimmed}" was not found in this project.${
        available ? ` Available: ${available}.` : ""
      }`,
    );
  }
  return {
    id: String(matches[0].environmentId),
    name: String(matches[0].name ?? ""),
  };
}

async function resolveHostAttachments(
  convexClient: ReturnType<typeof createConvexClients>["convexClient"],
  projectId: string,
  suite: SuiteDoc,
  hosts: Array<{ host: string; servers?: string[] }>,
): Promise<Array<{ namedHostId: string; selectedServerIds?: string[] }>> {
  if (hosts.length === 0) return [];
  requireProjectIdShape(projectId);
  let hostList: any[];
  try {
    hostList = await convexClient.query("hosts:listHosts" as any, {
      projectId,
    });
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  const byId = new Map<string, any>();
  const byName = new Map<string, any[]>();
  for (const h of hostList ?? []) {
    byId.set(String(h.hostId), h);
    const key = String(h.name ?? "").toLocaleLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), h]);
  }
  const bindingByName = new Map<string, string>();
  const bindingIds = new Set<string>();
  for (const b of suite.environment?.serverBindings ?? []) {
    if (b?.projectServerId) {
      const id = String(b.projectServerId);
      bindingIds.add(id);
      bindingByName.set(String(b.serverName).toLocaleLowerCase(), id);
    }
  }

  return hosts.map(({ host, servers }) => {
    const trimmed = host.trim();
    let resolved = byId.get(trimmed);
    if (!resolved) {
      const matches = byName.get(trimmed.toLocaleLowerCase()) ?? [];
      if (matches.length > 1) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          `Host name "${trimmed}" is ambiguous; use the host id.`,
        );
      }
      resolved = matches[0];
    }
    if (!resolved) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        `Host "${trimmed}" not found in this project.`,
      );
    }
    const attachment: { namedHostId: string; selectedServerIds?: string[] } = {
      namedHostId: String(resolved.hostId),
    };
    if (servers !== undefined) {
      attachment.selectedServerIds = servers.map((entry) => {
        const trimmed = entry.trim();
        const byName = bindingByName.get(trimmed.toLocaleLowerCase());
        if (byName) return byName;
        if (bindingIds.has(trimmed)) return trimmed;
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          `Server "${entry}" is not in the suite's environment by name (as bound) or id; add it via environment.servers first.`,
        );
      });
    }
    return attachment;
  });
}

// ── Run launch: the core both run routes share ───────────────────────

/** What a successful launch produced, in the shape both 202 receipts echo. */
interface LaunchedEvalRun {
  runId: string;
  suiteId: string;
  /**
   * What the run IS, not what a launch would make it. `running` for a fresh
   * start; on an idempotent replay, the existing run's own status — which may
   * already be terminal.
   */
  status: string;
  /** This request replayed an existing run instead of starting one. */
  deduped: boolean;
  caseUpsert: unknown;
  servers: Array<{ id: string; name?: string }>;
  environment: {
    id: string;
    name: string | undefined;
    revision: number | undefined;
  } | null;
}

/**
 * Connect the servers, prepare the run, and DETACH its execution.
 *
 * EXTRACTED rather than forked: the batch route launches N of these, and a
 * second copy of manager lifecycle + prepare + detach + finalize-on-failure is
 * exactly the kind of duplicate that drifts silently — one route gains a
 * cleanup path the other never learns about, and the symptom is a stranded
 * `running` row nobody can explain.
 *
 * `onSettled` fires EXACTLY ONCE, when the detached execution finishes. It does
 * NOT fire when this function throws: a synchronous launch failure never
 * reaches background execution, so its caller owns that accounting. That split
 * is the whole reason release is a callback here rather than done inline — a
 * group holds one slot across N siblings and must release it only after the
 * last of them settles, however each of them ended.
 */
async function launchEvalRun(params: {
  callerContext: ReturnType<typeof callerContextFromHono>;
  xaaIssuer: ReturnType<typeof resolveXaaIssuer>;
  projectId: string;
  convexAuthToken: string;
  /**
   * The vocabulary this request negotiated. Inline tests reach storage from
   * here, so they answer to the same refusal the case routes apply — without
   * it this launcher was the one ingress where a vocabulary-1 client could
   * author `role: "required"`.
   */
  vocabulary: EvalVocabulary;
  body: Record<string, unknown> & {
    tests: PublicInlineTest[];
    suiteId?: string;
    caseIds?: string[];
    resumeFromRunId?: string;
    idempotencyKey?: string;
    accounts?: z.infer<typeof runAccountsSchema>;
    matchOptionsOverride?: MatchOptionsInput;
  };
  suiteRerun: boolean;
  accountSource?: { runId?: string; caseIds?: string[] };
  environmentId: string | undefined;
  environmentLaunch: ResolvedEnvironmentForLaunch | undefined;
  serverIds: string[];
  serverNames: string[] | undefined;
  /**
   * The host config THIS run executes under, already resolved by the caller
   * (the dry run below loads one per target for the harness gate). Connecting
   * without it made the v1 path the only launcher that ignored its host's
   * protocol pins, timeouts and advertised capabilities entirely.
   */
  hostConfig?: Record<string, unknown>;
  hostAttachments?: Array<{
    namedHostId: string;
    selectedServerIds?: string[];
  }>;
  /**
   * The DECLARED launcher and CI envelope, read off this request's headers.
   *
   * Headers, not body: both `/v1` eval-run bodies are `.strict()`, so a new
   * body field is a 400 on any server that predates it — self-hosted and
   * staging included — while an unknown header is ignored everywhere. See
   * `utils/launch-context.ts`.
   */
  launchContext?: LaunchContext;
  onSettled: () => void;
}): Promise<LaunchedEvalRun> {
  const {
    projectId,
    convexAuthToken,
    body,
    suiteRerun,
    environmentId,
    environmentLaunch,
    serverIds,
    serverNames,
    onSettled,
  } = params;

  // Manual connection lifecycle (mirrors the web stream-test-case route):
  // the manager must outlive this request — it is the background task's MCP
  // transport — so `withManager`'s request-scoped teardown can't be used.
  // Connect AS the run's host. The v1 body carries no pins of its own (there
  // is no browser to send them), so everything here comes from the host the
  // dry run already resolved for this target.
  const hostPins = params.hostConfig
    ? buildHostConnectionPins(params.hostConfig, WEB_CALL_TIMEOUT_MS)
    : undefined;
  // Typed as the MANAGER's own pin shape, not the host reader's narrower one:
  // the conformance overlays below add suppression switches (`firstPageOnly`,
  // …) that a host-derived pin object has no field for, and inferring their
  // generic from the narrow type drops every knob they were called to apply.
  const basePins: NonNullable<
    Parameters<typeof createAuthorizedManager>[7]
  >["initializePins"] = hostPins?.initializePins;
  const hostInitializePins = params.hostConfig
    ? applyHostConformanceKnobs(
        applyHostParamMirroring(
          basePins,
          mirrorToolParamHeadersFromMcpProfile(params.hostConfig.mcpProfile),
        ),
        conformanceKnobsFromMcpProfile(params.hostConfig.mcpProfile),
      )
    : undefined;
  if (body.accounts && !body.suiteId) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Save the suite before selecting run accounts.");
  }
  const runAccounts = body.accounts?.map(({ serverId, accountId }) => ({
    serverId,
    connectionId: accountId,
  }));
  const { convexClient } = createConvexClients(convexAuthToken);
  // A resume runs only its source's unfinished cases, and the backend checks
  // the plan against that selection, so the plan covers the same cases.
  const accountCaseIds =
    params.accountSource?.caseIds ??
    body.caseIds ??
    (body.resumeFromRunId && body.suiteId
      ? (
          await readResumeSource(convexClient, {
            runId: body.resumeFromRunId,
            suiteId: body.suiteId,
            idempotencyKey: body.idempotencyKey,
          })
        )?.caseIds
      : undefined);
  const plan = body.suiteId
    ? await loadEvalRunAccountPlan(convexClient, {
        suiteId: body.suiteId,
        ...(accountCaseIds?.length ? { caseIds: accountCaseIds } : {}),
        ...(params.accountSource?.runId ? { sourceRunId: params.accountSource.runId } : {}),
        serverIds,
        ...(runAccounts ? { runAccounts } : {}),
      })
    : null;
  const open = (connectionIdSets?: ConnectionIdSets) => createAuthorizedManager(
    params.callerContext,
    convexAuthToken,
    projectId,
    serverIds,
    hostPins?.timeoutMs ?? WEB_CALL_TIMEOUT_MS,
    undefined,
    params.hostConfig ? hostClientCapabilities(params.hostConfig) : undefined,
    {
      // Eval setup has no iteration sandbox and cannot reserve a personal Computer.
      pluginComputerRuntime: false,
      ...(connectionIdSets ? { connectionIdSets } : {}),
      serverNames,
      // The issuer makes per-server XAA servers mint instead of failing with
      // 'Missing XAA issuer'. The enterprise policy now comes from the run's
      // own host, like every other launcher's.
      xaaIssuer: params.xaaIssuer,
      ...(params.hostConfig
        ? { xaaPolicy: xaaPolicyFromMcpProfile(params.hostConfig.mcpProfile) }
        : {}),
      ...(hostInitializePins ? { initializePins: hostInitializePins } : {}),
      ...(hostPins?.mcpProtocolVersionsByServerId
        ? {
            mcpProtocolVersionsByServerId:
              hostPins.mcpProtocolVersionsByServerId,
          }
        : {}),
      ...(hostPins?.requestTimeoutByServerId
        ? { requestTimeoutByServerId: hostPins.requestTimeoutByServerId }
        : {}),
    },
    // A mock with sign-in refuses here, before the backend's own run refusal.
  ).catch(rethrowMockSignInRunRefusal);
  const connectionIdSets = await loadSuiteConnectionIdSets(convexClient, { suiteId: body.suiteId, serverIds });
  const groups = plan
    ? await openEvalAccountGroups(plan, async (sets) => (await open(sets)).manager, connectionIdSets)
    : undefined;
  const manager = groups?.first ?? (await open(connectionIdSets)).manager;
  const close = () => groups ? groups.close() : manager.disconnectAllServers();

  let prepared: PreparedEvalRun;
  try {
    prepared = await prepareEvalRun(manager, {
      ...(body as any),
      // Public → internal match-option vocabulary, resolved at the boundary so
      // nothing downstream learns there were ever two.
      ...(body.matchOptionsOverride !== undefined
        ? {
            matchOptionsOverride: toInternalMatchOptions(
              body.matchOptionsOverride,
            ),
          }
        : {}),
      // Project the public `steps`-based inline tests onto the internal
      // run-schema test shape the pipeline still consumes.
      // An explicit arrow, never a bare reference: `Array.prototype.map` passes
      // the INDEX as the second argument, so `.map(publicInlineTestToRunTest)`
      // would hand element 0 vocabulary 0 and element 1 vocabulary 1.
      tests: body.tests.map((test) =>
        publicInlineTestToRunTest(test, params.vocabulary),
      ),
      ...(params.hostAttachments
        ? { hostAttachments: params.hostAttachments }
        : {}),
      serverIds,
      serverNames,
      // The SELECTED id, which may have been auto-derived from a
      // single-environment suite — not `body.environmentId`. Passing it makes
      // the shared path pin the run to the revision resolved above
      // (`expectedEnvironmentRevision`), instead of letting the backend
      // re-select the same environment unpinned.
      environmentId,
      projectId,
      ...(groups && plan ? {
        evalAccounts: { plan, requested: runAccounts, managerForCase: groups.forCase },
      } : {}),
      suiteRerun,
      convexAuthToken,
      // STAMPED, and deliberately unchanged. Everything that reaches this
      // route is an API call, whatever it calls itself; `launchContext` below
      // carries the caller's own claim as a separate, clearly-labelled field.
      source: "api",
      ...(params.launchContext ? { launchContext: params.launchContext } : {}),
      // Reuse this exact resolution (and its revision) rather than letting
      // the shared path resolve again — the run must be pinned to the
      // revision whose servers the manager just connected.
      ...(environmentLaunch ? { resolvedEnvironment: environmentLaunch } : {}),
    });
  } catch (error) {
    await close();
    throw error;
  }

  // Detach: the runner owns terminal run status. A replay of a finished run
  // executes nothing (see `detachPreparedEvalRun`), and the slot and the
  // manager are settled either way.
  detachPreparedEvalRun({
    prepared,
    convexAuthToken,
    logPrefix: "[v1 evals]",
    logContext: { projectId },
    cleanup: () => {
      onSettled();
      return close();
    },
  });

  return {
    runId: prepared.runId,
    suiteId: prepared.suiteId,
    // `running` for a launch or a replay still in flight; a replay of a
    // finished run reports what it finished as.
    status: prepared.status ?? "running",
    deduped: prepared.deduped === true,
    caseUpsert: prepared.caseUpsert,
    // The servers the run connects to — explicit or derived from the
    // suite's saved selection — so callers that omitted serverIds can
    // see what the run targets. Names are present when known (always,
    // on the derived path).
    servers: serverIds.map((serverId, index) => ({
      id: serverId,
      ...(serverNames?.[index] ? { name: serverNames[index] } : {}),
    })),
    // The environment this run is pinned to, at the revision whose servers
    // were just connected. Echoed even when the caller omitted it, because
    // a single-environment suite auto-selects — the caller would otherwise
    // have no way to know an environment was applied. `null` on a legacy run.
    environment: environmentLaunch
      ? {
          id: environmentLaunch.environmentRef.environmentId,
          name: environmentLaunch.environmentRef.name,
          revision: environmentLaunch.environmentRef.revision,
        }
      : null,
  };
}

/**
 * Resolve the server set — and, when applicable, the environment — that one
 * launch connects. The decision that must happen BEFORE a manager is built and
 * before anything spends.
 *
 * Shared by both routes for the reason the launcher is: the environment rules
 * here (attachment, override exclusivity, ambiguity) are the ones a caller
 * hits, and they have to be the same rules on both surfaces.
 */
async function resolveLaunchServers(params: {
  convexAuthToken: string;
  projectId: string;
  suiteId: string | undefined;
  suiteReadPhase: EvalReadPhase;
  requestedEnvironmentId: string | undefined;
  namedHostId: string | undefined;
  requestedServerIds: string[];
  requestedServerNames: string[] | undefined;
  ephemeralEnvironment?: boolean;
}): Promise<{
  /** The suite the selection read, for callers that check more than scope. */
  suite: SuiteDoc | undefined;
  environmentId: string | undefined;
  environmentLaunch: ResolvedEnvironmentForLaunch | undefined;
  serverIds: string[];
  serverNames: string[] | undefined;
}> {
  const { convexAuthToken, projectId, suiteId, namedHostId } = params;

  // WHICH environment this run uses is decided from the suite's attachments,
  // not from the caller's word — and decided HERE, before `prepareEvalRun`
  // authors a suite or a case and before the manager opens a connection, so an
  // unattached environment, an ambiguous multi-environment suite, or a server
  // override on an environment-based suite all fail with nothing written. See
  // `selectSuiteEnvironmentId` for the full rule. Inline-only runs (no suiteId)
  // have no attachments to consult, and the schema already forbids
  // `environmentId` without a `suiteId`.
  const suite = suiteId
    ? await readSuiteInProject(
        convexAuthToken,
        projectId,
        suiteId,
        params.suiteReadPhase,
      )
    : undefined;
  const environmentId = suite
    ? await selectSuiteEnvironmentId({
        convexAuthToken,
        projectId,
        suite,
        requestedEnvironmentId: params.requestedEnvironmentId,
        hasServerOverride: params.requestedServerIds.length > 0,
        serverField: "serverIds",
        ...(params.ephemeralEnvironment === true
          ? { ephemeralEnvironment: true }
          : {}),
      })
    : undefined;

  // The environment owns its server set, so resolve it before the manager is
  // built: the manager must connect the environment's closed set (including the
  // servers its pinned plugin versions contribute), not the suite's saved
  // selection — connecting the wrong set would make the tool snapshot disagree
  // with what the run executes. The resolved value is handed to
  // `prepareEvalRun` as `resolvedEnvironment` so it doesn't resolve a second
  // time and risk a different revision.
  let environmentLaunch: ResolvedEnvironmentForLaunch | undefined;
  let serverIds = params.requestedServerIds;
  let serverNames = params.requestedServerNames;
  if (environmentId) {
    const convex = createConvexClient(convexAuthToken);
    try {
      environmentLaunch = await resolveEnvironmentForLaunch(convex, {
        serverSource: EVAL_LAUNCH_SERVER_SOURCE,
        projectId,
        environmentId,
      });
    } catch (error) {
      throw translateEnvironmentResolveError(error);
    }
    serverIds = environmentServerIds(environmentLaunch);
    serverNames = environmentServerNames(environmentLaunch);
  } else if (serverIds.length === 0) {
    // Omitted serverIds on a rerun (the schema guarantees suiteId here):
    // connect the suite's saved server selection — the exact set the run
    // snapshot will reference — instead of making the caller guess it.
    const selection = await fetchSuiteRunServerSelection(
      convexAuthToken,
      suiteId!,
      namedHostId,
      namedHostId ? "preflight" : "authorized",
    );
    serverIds = selection.serverIds;
    serverNames = selection.serverNames;
  }

  return { suite, environmentId, environmentLaunch, serverIds, serverNames };
}

/** A target in the caller's own words, for a per-target error message. */
function describeRunGroupTarget(target: {
  environmentId?: string;
  namedHostId?: string;
  name?: string;
}): string {
  if (target.namedHostId) {
    return target.name
      ? `Host "${target.name}" (${target.namedHostId})`
      : `Host ${target.namedHostId}`;
  }
  return `Environment ${target.environmentId}`;
}

/**
 * Flatten one target's launch failure into the receipt's `{code, message}`.
 *
 * The CODE is preserved when the error carries one, because a per-target entry
 * is the only place a caller learns why THAT target failed — collapsing an
 * `ENVIRONMENT_REVISION_CONFLICT` (retry this target) and a genuine internal
 * error (do not) into one opaque string would make the receipt unactionable.
 */
function describeLaunchFailure(error: unknown): {
  code: string;
  message: string;
  recovery?: CreditRecovery;
  idempotentReplay?: boolean;
} {
  if (error instanceof WebRouteError) {
    // A credit refusal's one next step rides on the entry, re-parsed so only a
    // well-formed, on-origin recovery is echoed. Without it a fan-out target
    // refused for credits reads like any other failure, and the caller cannot
    // tell it apart from a fault.
    const recovery = parseCreditRecovery(error.details?.recovery);
    const idempotentReplay = error.details?.idempotentReplay;
    return {
      code: String(error.code ?? ErrorCode.INTERNAL_ERROR),
      message: error.message.slice(0, 500),
      ...(recovery ? { recovery } : {}),
      // Whether this target's key was already refused, so the caller can
      // tell its own replay apart from a first refusal.
      ...(typeof idempotentReplay === "boolean" ? { idempotentReplay } : {}),
    };
  }
  return {
    code: ErrorCode.INTERNAL_ERROR,
    message: (error instanceof Error ? error.message : String(error)).slice(
      0,
      500,
    ),
  };
}

// ── Routes ───────────────────────────────────────────────────────────

// POST /v1/projects/:projectId/eval-runs
// Create a suite run (existing suiteId rerun and/or inline tests) and start
// executing it in the background. Responds 202 with the runId immediately;
// poll GET /eval-runs/:runId for progress.
evals.post("/projects/:projectId/eval-runs", async (c) => {
  const projectId = c.req.param("projectId");
  // Read WITHOUT injecting path params, so the strict schema sees only the
  // caller's fields. `projectId` is a declared key and is merged back in —
  // path wins over a body value, same as before.
  const rawBody = await readJsonObjectBody(c);
  const headerIdempotencyKey = readIdempotencyKey(c);
  const body = parseWithSchema(createEvalRunSchema, {
    ...rawBody,
    projectId,
    // The HEADER wins over any body value. Both are caller-supplied, but the
    // header is the transport-level channel unattended clients use, and it is
    // the one the agent adapter controls — a body key could otherwise be
    // shaped by model output.
    ...(headerIdempotencyKey ? { idempotencyKey: headerIdempotencyKey } : {}),
  });

  // `suiteRerun` semantics from the web surface: a bare `suiteId` rerun has
  // no inline tests to upsert, so it is ALWAYS a rerun — forcing true here
  // (even over an explicit `suiteRerun: false`) keeps a caller from baking
  // suite defaults into per-case overrides on a plain rerun.
  const suiteRerun =
    Boolean(body.suiteId) && body.tests.length === 0
      ? true
      : (body.suiteRerun ?? false);

  // Fail unknown models now, with a pointer to valid ids, rather than
  // letting the detached run die later with an opaque stream error.
  assertInlineTestModelsValid(body.tests, body.modelApiKeys);

  // Resolved once, synchronously: the background task captures this token
  // in its closure (its TTL covers a capped run; see v1-convex-token.ts).
  // It is ALSO the bearer handed to the manager: the manager's
  // bearer-forwarding paths (hosted OAuth force-refresh, secret reveal)
  // hit Convex's JWT-only surfaces, where an `sk_` API key is useless —
  // same swap `runEphemeralConnection` does for the synchronous routes.
  const convexAuthToken = await getConvexBearerForRequest(c);

  // A resume that names no target runs where the stopped run ran. Picked from
  // the source run so this route neither refuses a multi-environment suite nor
  // connects, and sends, an attachment the stopped run never used.
  if (
    body.resumeFromRunId &&
    body.suiteId &&
    !body.environmentId &&
    !body.namedHostId &&
    !body.serverIds?.length &&
    !body.hosts?.length &&
    body.ephemeralEnvironment !== true
  ) {
    const suiteId = body.suiteId;
    const suite = await readSuiteInProject(
      convexAuthToken,
      projectId,
      suiteId,
      "preflight",
    );
    const sourceRun = await readResumeSourceRun(
      convexAuthToken,
      projectId,
      suiteId,
      body.resumeFromRunId,
    ).catch(async (error: unknown) => {
      // The backend returns a keyed retry's run before it reads the source,
      // so a source deleted since the first launch must not refuse it here:
      // the retry takes the target of the run its key already started.
      if (
        !(error instanceof WebRouteError) ||
        error.details?.reason !== "RESUME_SOURCE_NOT_FOUND"
      ) {
        throw error;
      }
      const startedRunId = await resumeKeyStartedRunId(
        createConvexClient(convexAuthToken),
        body.idempotencyKey,
        suiteId,
      );
      if (!startedRunId) throw error;
      return readSourceRun(convexAuthToken, projectId, startedRunId);
    });
    Object.assign(body, resumeTargetFor(suite, sourceRun));
  }

  const { suite, environmentId, environmentLaunch, serverIds, serverNames } =
    await resolveLaunchServers({
      convexAuthToken,
      projectId,
      suiteId: body.suiteId,
      suiteReadPhase: "preflight",
      requestedEnvironmentId: body.environmentId,
      namedHostId: body.namedHostId,
      requestedServerIds: body.serverIds ?? [],
      requestedServerNames: body.serverNames,
      ...(body.ephemeralEnvironment === true
        ? { ephemeralEnvironment: true }
        : {}),
    });
  // A launch that writes the suite meets the same refusal as the case routes
  // (PLB-238), before any server connects. It takes no marker: the run path
  // writes without one, so the platform would refuse it anyway.
  if (
    suite &&
    evalLaunchWritesSuite({
      suiteRerun,
      refreshSnapshot: body.refreshSnapshot,
      environmentLaunch: Boolean(environmentId),
    })
  ) {
    assertSuiteWritableViaApi(suite);
  }

  // Resolve all inline attachments before authoring, including server picks.
  const hostAttachments = body.hosts?.length
    ? await resolveHostAttachments(
        createConvexClient(convexAuthToken),
        projectId,
        {
          environment: {
            serverBindings: serverIds.map((id, index) => ({
              projectServerId: id,
              serverName: serverNames?.[index] ?? id,
            })),
          },
        },
        body.hosts,
      ).then((attachments) =>
        attachments.map((attachment) => ({
          ...attachment,
          // An attachment that named no `servers` still has to run the servers
          // THIS run resolved. Left undefined, the backend composes the host's
          // own required set instead — so `hosts: [{host}]` would author a
          // suite bound to different servers than the identical call without
          // `hosts`, and a later rerun of it would connect the wrong set.
          selectedServerIds: attachment.selectedServerIds ?? serverIds,
        })),
      )
    : undefined;
  if (hostAttachments?.length === 1 && !body.namedHostId) {
    body.namedHostId = hostAttachments[0].namedHostId;
  }
  if (
    hostAttachments?.length &&
    body.namedHostId &&
    !hostAttachments.some(
      (attachment) => attachment.namedHostId === body.namedHostId,
    )
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "namedHostId must be one of the inline suite's hosts.",
    );
  }

  // The host this run executes under. The group route gets one per target from
  // its dry run; this single-run path has no dry run, so it loads its own.
  // `loadSuiteHostConfig` is never hostless — a suite with no attachment and no
  // config resolves to the default MCPJam host.
  const runHostConfig = await loadSuiteHostConfig(
    createConvexClient(convexAuthToken),
    body.suiteId,
    body.namedHostId ?? environmentLaunch?.hostId,
  );

  const slotKey = orgConcurrencyKey(c);
  if (!tryAcquireRunSlot(slotKey)) {
    return v1Error(
      c,
      "RATE_LIMITED",
      `Too many concurrent eval runs (max ${MAX_CONCURRENT_RUNS}). Wait for an active run to finish.`,
      {
        reason: "CONCURRENT_RUN_LIMIT",
        maxConcurrentRuns: MAX_CONCURRENT_RUNS,
      },
    );
  }

  // Manual connection lifecycle (mirrors the web stream-test-case route):
  // the manager must outlive this request — it is the background task's MCP
  // transport — so `withManager`'s request-scoped teardown can't be used.
  let released = false;
  const releaseSlotOnce = () => {
    if (!released) {
      released = true;
      releaseRunSlot(slotKey);
    }
  };

  try {
    const launched = await launchEvalRun({
      callerContext: callerContextFromHono(c),
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
      projectId,
      convexAuthToken,
      vocabulary: vocabularyOf(c),
      hostConfig: runHostConfig,
      hostAttachments,
      launchContext: readLaunchContext(c),
      body,
      suiteRerun,
      environmentId,
      environmentLaunch,
      serverIds,
      serverNames,
      onSettled: releaseSlotOnce,
    });

    return v1Resource(
      c,
      {
        runId: launched.runId,
        suiteId: launched.suiteId,
        // The run's REAL status. A replay of a finished run reports what it
        // finished as; only a launch reports `running`.
        status: launched.status,
        // Present so a caller can tell "I started this" from "this already
        // existed and I got it back" without diffing run ids across retries.
        ...(launched.deduped ? { deduped: true } : {}),
        caseUpsert: launched.caseUpsert,
        servers: launched.servers,
        environment: launched.environment,
        // Echoed as a LABEL, never as quota: a caller-supplied group id groups
        // rows for display. Its one other effect only ever narrows: runs that
        // share it share their suite's maxConcurrentCases (EFTW-105). Grouped-launch semantics —
        // one org slot for a whole fan-out, validate-all-then-launch — live
        // exclusively on POST /eval-run-groups, where the server mints the id
        // itself. Honouring a client id here would let a caller claim group
        // treatment for N independent single launches.
        ...(body.runGroupId ? { runGroupId: body.runGroupId } : {}),
      },
      202,
    );
  } catch (error) {
    releaseSlotOnce();
    // An import refusal is actionable BY THE CALLER — approve the case for this
    // run or exclude it — so it must not escape as a 500.
    throw translateImportIneligibleError(error) ?? error;
  }
});

// ── POST /v1/projects/:projectId/eval-run-groups ─────────────────────
//
// Launch ONE run per target (attached environments, or attached named hosts)
// under a single server-minted group id.
//
// THE ONLY SURFACE WITH GROUPED-LAUNCH QUOTA SEMANTICS. `POST /eval-runs`
// accepts a `runGroupId` as a display label and gives it no quota treatment
// whatsoever, because a caller-supplied id is a claim about intent and this
// route is the only place the server can verify one: it mints the id, bounds
// the fan-out, validates every target before launching any of them, and holds
// exactly one concurrency slot for the whole group.
const evalRunGroupTargetSchema = z.union([
  z.object({ environmentId: z.string().min(1) }).strict(),
  z.object({ namedHostId: z.string().min(1) }).strict(),
]);

// STRICT, and the body is read without the path params merged in so it can be.
// The published spec says `additionalProperties: false` here; a non-strict
// schema would make that a lie in the one direction that costs a caller
// something — `refreshSnapshot` (valid on the single-run route, and a PERSISTED
// suite mutation there) would be accepted, dropped, and reported as success,
// leaving the caller believing a snapshot refreshed that never did.
const createEvalRunGroupSchema = z
  .object({
    suiteId: z.string().min(1),
    accounts: runAccountsSchema.optional(),
    targets: z
      .array(evalRunGroupTargetSchema)
      .min(1)
      .max(MAX_RUN_GROUP_TARGETS),
    iterationOverride: z.number().int().min(1).max(10).optional(),
    caseIds: z.array(z.string().min(1)).min(1).optional(),
    // Both vocabularies, same union and same normalization as the single-run
    // route — a knob that works on one launch shape and not the other is a knob
    // callers have to remember two rules for.
    matchOptionsOverride: matchOptionsInputSchema.optional(),
    skillsOverride: z.literal("exclude").optional(),
    notes: z.string().optional(),
    passCriteria: passCriteriaSchema.optional(),
    idempotencyKey: z.string().min(1).max(256).optional(),
    ephemeralEnvironment: z.boolean().optional(),
    /** Every target runs in this mode; see `POST /eval-runs`. */
    mode: evalRunModeSchema.optional(),
    /**
     * Per-run approval of `approximated` imported cases, by hosted case id.
     *
     * The SAME approvals go to every target. A case's approximation is
     * approximated the same way on each of them, so approving per target would
     * make one human decision into N, and the caller who approved it once meant
     * it once.
     */
    importApprovals: z
      .array(
        z
          .object({
            testCaseId: z.string().min(1),
            reason: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  // STRICT, like every other v1 write body: the published contract says an
  // unknown key is invalid, and the two knobs this route deliberately omits
  // (`serverIds`, `refreshSnapshot`) are exactly the ones a caller is most
  // likely to try. Stripping them would answer 202 while silently discarding
  // the knob the caller asked for.
  .strict();

/**
 * Deterministic group id for a keyed launch.
 *
 * DERIVED from the caller's key rather than minted and then recorded: a
 * recorded mapping has to survive the crash it exists to protect against, and
 * a derivation cannot be lost. A replay after a crash mid-launch re-enters the
 * loop with the SAME group id and the same per-target run keys, so every
 * target that already started dedupes at the run level instead of launching a
 * second paid run — and the rebuilt receipt names the original run ids.
 *
 * An unkeyed launch is given a random key first, which the receipt returns,
 * so its refused targets can be replayed the same way.
 */
function deriveRunGroupId(suiteId: string, idempotencyKey: string): string {
  return createHash("sha256")
    .update(`eval-run-group:${suiteId}:${idempotencyKey}`)
    .digest("hex")
    .slice(0, 32);
}

evals.post("/projects/:projectId/eval-run-groups", async (c) => {
  const projectId = c.req.param("projectId");
  const headerIdempotencyKey = readIdempotencyKey(c);
  // Read WITHOUT the path params merged in, so the strict schema above sees
  // only the caller's fields and an unsupported knob is refused rather than
  // silently dropped. `projectId` comes from the path either way — merging it
  // in and destructuring it back out would only give `.strict()` two keys the
  // caller never sent.
  const body = parseWithSchema(createEvalRunGroupSchema, {
    ...(await readJsonObjectBody(c)),
    // Same precedence as the single-run route: the header is the
    // transport-level channel unattended clients control, and a body key could
    // be shaped by model output.
    ...(headerIdempotencyKey ? { idempotencyKey: headerIdempotencyKey } : {}),
  });

  // ONE AXIS PER GROUP, mirroring the rule the web fan-out already follows.
  // A mixed group would have to answer "does this host run inside that
  // environment, or beside it?", and every answer to that is a cross product
  // nobody asked for.
  const environmentTargets = body.targets.filter(
    (target): target is { environmentId: string } => "environmentId" in target,
  );
  const hostTargets = body.targets.filter(
    (target): target is { namedHostId: string } => "namedHostId" in target,
  );
  if (environmentTargets.length > 0 && hostTargets.length > 0) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Targets must be all environments or all hosts, not a mix — a group fans out along ONE axis.",
      { reason: "HETEROGENEOUS_TARGETS" },
    );
  }

  const convexAuthToken = await getConvexBearerForRequest(c);
  const suite = await readSuiteInProject(
    convexAuthToken,
    projectId,
    body.suiteId,
    "preflight",
  );

  // Deduplicate by resolved id, preserving the caller's order. Two entries for
  // the same target are one target, not two paid runs.
  const attachedEnvironmentIds = suiteEnvironmentIds(suite);
  const attachedHosts: Array<{ id: string; name: string }> = Array.isArray(
    suite.hostAttachments,
  )
    ? suite.hostAttachments.map((host: any) => ({
        id: String(host.namedHostId),
        name: String(host.hostName ?? ""),
      }))
    : [];

  const seen = new Set<string>();
  const targets: Array<{
    environmentId?: string;
    namedHostId?: string;
    name?: string;
  }> = [];
  for (const target of body.targets) {
    const id =
      "environmentId" in target ? target.environmentId : target.namedHostId;
    // THE ROUTE THAT TAUGHT THE MODEL TO CONCATENATE. A grouped launch hands
    // back N ids, and `evalRunGroupTargetSchema` types each target id as a
    // plain string — so the same joined-ids value that broke the run-polling
    // route arrives here in a body field. The ephemeral branch below forwards
    // it to `projectEnvironments:getEnvironment` (`v.id('projectEnvironments')`)
    // and the resolver forwards `namedHostId` to `v.id('hosts')`, both through
    // the WRITE translator, which has no argument-validation branch and so
    // answers its terminal 500 — `origin=mcpjam`, captured, paging.
    //
    // Gated before the dedup so a malformed value cannot even occupy a slot in
    // `seen`, and before the attachment checks so the two answers stay
    // distinguishable: "not a Convex id" is a 404 like any other unnameable
    // resource, while "a real id that is not attached to this suite" keeps its
    // 400 and its list of what IS acceptable.
    requireConvexIdShape(
      id,
      "environmentId" in target ? "environmentId" : "namedHostId",
      {
        scope: "v1.evals",
        notFoundMessage:
          "environmentId" in target
            ? "Environment not found"
            : "Host not found",
      },
    );
    if (seen.has(id)) continue;
    seen.add(id);
    if ("environmentId" in target) {
      // VALIDATE EVERY TARGET BEFORE LAUNCHING ANY: a group that starts target
      // 1 and then rejects target 2 has already spent on a request that was
      // never satisfiable, and there is no refund for a started run.
      if (body.ephemeralEnvironment === true) {
        await assertEphemeralEnvironmentLaunchable(
          convexAuthToken,
          projectId,
          target.environmentId,
        );
      } else if (!attachedEnvironmentIds.includes(target.environmentId)) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          `Environment ${
            target.environmentId
          } is not attached to this suite. Attached environments: ${await describeAttachedEnvironments(
            convexAuthToken,
            projectId,
            attachedEnvironmentIds,
          )}.`,
          {
            reason: "ENVIRONMENT_NOT_ATTACHED",
            environmentId: target.environmentId,
            environmentIds: attachedEnvironmentIds,
          },
        );
      }
      targets.push({ environmentId: target.environmentId });
    } else {
      const host = attachedHosts.find(
        (candidate) => candidate.id === target.namedHostId,
      );
      if (!host) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          attachedHosts.length === 0
            ? `Host ${target.namedHostId} is not attached to this suite, which has no hosts at all. Attach it first (PATCH the suite with hosts), then retry.`
            : `Host ${
                target.namedHostId
              } is not attached to this suite. Attached hosts: ${attachedHosts
                .map((candidate) => `"${candidate.name}" (${candidate.id})`)
                .join(", ")}.`,
          {
            reason: "HOST_NOT_ATTACHED",
            namedHostId: target.namedHostId,
            hostIds: attachedHosts.map((candidate) => candidate.id),
          },
        );
      }
      targets.push({ namedHostId: host.id, name: host.name });
    }
  }

  // DRY RUN, still before anything spends: resolve each target's servers and
  // run the static admission checks that need no run row — most importantly
  // the harness gate, so a suite pinned to a runtime this server cannot drive
  // is refused as a whole instead of after its first sibling has started.
  const resolved: Array<{
    target: (typeof targets)[number];
    servers: Awaited<ReturnType<typeof resolveLaunchServers>>;
    hostConfig: Record<string, unknown>;
  }> = [];
  // Whether each distinct harness runs on this machine, asked once per group.
  const localVenues = new Map<string, Promise<boolean>>();
  for (const target of targets) {
    const servers = await resolveLaunchServers({
      convexAuthToken,
      projectId,
      suiteId: body.suiteId,
      suiteReadPhase: "authorized",
      requestedEnvironmentId: target.environmentId,
      namedHostId: target.namedHostId,
      requestedServerIds: [],
      requestedServerNames: undefined,
      ...(body.ephemeralEnvironment === true
        ? { ephemeralEnvironment: true }
        : {}),
    });
    // The host config THIS target executes under. An environment pins its own
    // host, so an environment target must be judged on that host's config —
    // reading the suite's instead would gate the wrong thing in both
    // directions: a harness-hosted environment would slip the dry run (and
    // fail at prepare, after its siblings had already started, which is the
    // exact sequencing this dry run exists to prevent), and a legacy suite
    // config carrying a harness would refuse a group of environments that
    // never referenced it.
    const hostConfig = await loadSuiteHostConfig(
      createConvexClient(convexAuthToken),
      body.suiteId,
      // `ResolvedEnvironmentForLaunch.hostId` is the same host the run row will
      // freeze, so the dry run and the launch judge one configuration.
      target.namedHostId ?? servers.environmentLaunch?.hostId,
    );
    // …and the MODEL this target runs, which is the environment's override
    // when it sets one — not the host's own model. Judging the host model
    // would admit a harness environment whose override the harness cannot run
    // (and refuse one whose override fixes a host the harness can't run).
    const environmentModelOverride =
      servers.environmentLaunch?.modelId?.trim() || undefined;
    // Judged in the venue this target's own launch will pick, so a harness
    // that runs on this machine isn't refused as if it needed the cloud.
    const harness = harnessOfHostConfig(hostConfig);
    if (harness && !localVenues.has(harness)) {
      localVenues.set(harness, shouldUseLocalHarness(harness, convexAuthToken, projectId, { scope: "unattended" }));
    }
    const admission = checkEvalHarnessStaticAdmission({
      hostConfig: environmentModelOverride
        ? { ...hostConfig, modelId: environmentModelOverride }
        : hostConfig,
      serverIds: servers.serverIds,
      localExecution: harness ? await localVenues.get(harness) : false,
    });
    if (!admission.ok) {
      const reason = await explainEvalHarnessRefusal({ admission, bearer: convexAuthToken, projectId });
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `${describeRunGroupTarget(target)}: ${reason}`,
        { reason: "HARNESS_UNAVAILABLE", harness: admission.harness },
      );
    }
    await loadEvalRunAccountPlan(createConvexClients(convexAuthToken).convexClient, {
      suiteId: body.suiteId,
      ...(body.caseIds ? { caseIds: body.caseIds } : {}),
      serverIds: servers.serverIds,
      ...(body.accounts ? { runAccounts: body.accounts.map(({ serverId, accountId }) => ({
        serverId, connectionId: accountId,
      })) } : {}),
    });
    resolved.push({ target, servers, hostConfig });
  }

  const slotKey = orgConcurrencyKey(c);
  const slot = tryAcquireRunGroupSlot(slotKey, resolved.length);
  if (!slot) {
    return v1Error(
      c,
      "RATE_LIMITED",
      `Too many concurrent eval runs (max ${MAX_CONCURRENT_RUNS}). Wait for an active run to finish.`,
      {
        reason: "CONCURRENT_RUN_LIMIT",
        maxConcurrentRuns: MAX_CONCURRENT_RUNS,
      },
    );
  }

  // Keyed even when the caller sent no key, so replaying the launch with the
  // receipt's key starts only the targets that did not start the first time.
  const groupKey = body.idempotencyKey ?? randomUUID();
  const runGroupId = deriveRunGroupId(body.suiteId, groupKey);
  const callerContext = callerContextFromHono(c);
  const xaaIssuer = resolveXaaIssuer(c, HOSTED_MODE);
  // Read ONCE for the whole group: every sibling of a fan-out was launched by
  // the same process from the same CI job, so they must badge identically.
  const launchContext = readLaunchContext(c);
  const matchOptionsOverride =
    body.matchOptionsOverride === undefined
      ? undefined
      : toInternalMatchOptions(body.matchOptionsOverride);

  const entries: Array<Record<string, unknown>> = [];
  let startedCount = 0;
  let failedCount = 0;

  for (const { target, servers, hostConfig } of resolved) {
    const targetDto = {
      ...(target.environmentId ? { environmentId: target.environmentId } : {}),
      ...(target.namedHostId ? { namedHostId: target.namedHostId } : {}),
      ...(target.name ? { name: target.name } : {}),
    };
    try {
      const launched = await launchEvalRun({
        callerContext,
        xaaIssuer,
        projectId,
        convexAuthToken,
        vocabulary: vocabularyOf(c),
        hostConfig,
        launchContext,
        body: {
          suiteId: body.suiteId,
          tests: [],
          ...(body.accounts ? { accounts: body.accounts } : {}),
          runGroupId,
          ...(body.iterationOverride !== undefined
            ? { iterationOverride: body.iterationOverride }
            : {}),
          ...(body.caseIds ? { caseIds: body.caseIds } : {}),
          ...(matchOptionsOverride ? { matchOptionsOverride } : {}),
          ...(body.skillsOverride
            ? { skillsOverride: body.skillsOverride }
            : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.passCriteria ? { passCriteria: body.passCriteria } : {}),
          ...(target.namedHostId ? { namedHostId: target.namedHostId } : {}),
          ...(body.ephemeralEnvironment === true
            ? { ephemeralEnvironment: true }
            : {}),
          ...(body.importApprovals
            ? { importApprovals: body.importApprovals }
            : {}),
          ...(body.mode ? { mode: body.mode } : {}),
          // PER-TARGET run key derived from the group key. This is what makes a
          // replay after a crash mid-launch safe: each target dedupes at the
          // RUN level against the run the first attempt created, instead of
          // every sibling colliding on one key (which would return target 1's
          // run for every target) or sharing none (which would double-launch).
          idempotencyKey: deriveItemIdempotencyKey(
            `eval-run-group:${runGroupId}`,
            target.environmentId ?? target.namedHostId ?? "",
          ),
        },
        // A group launches persisted suites only — there are no inline tests to
        // upsert, so every target is a rerun.
        suiteRerun: true,
        environmentId: servers.environmentId,
        environmentLaunch: servers.environmentLaunch,
        serverIds: servers.serverIds,
        serverNames: servers.serverNames,
        onSettled: () => releaseRunGroupSlotRef(slot),
      });
      startedCount += 1;
      entries.push({
        target: targetDto,
        status: "started",
        runId: launched.runId,
        // `runStatus`, not a second `status`: the entry's own `status` is the
        // started/failed discriminant, and two fields with one name is how a
        // reader ends up branching on the wrong one.
        //
        // The run's REAL status, so a target that replayed a finished run says
        // so instead of claiming to be running.
        runStatus: launched.status,
        ...(launched.deduped ? { deduped: true } : {}),
        servers: launched.servers,
        environment: launched.environment,
        caseUpsert: launched.caseUpsert,
      });
    } catch (error) {
      // This target never reached background execution, so its `.finally`
      // will never run — decrement HERE or the group's slot outlives it.
      releaseRunGroupSlotRef(slot);
      failedCount += 1;
      // Same translation as the single route: `describeLaunchFailure` keeps a
      // `WebRouteError`'s code and message and flattens everything else to
      // `INTERNAL_ERROR`, so the refusal has to become one first or the entry
      // reports a server fault for a decision the caller can make.
      const failure = describeLaunchFailure(
        translateImportIneligibleError(error) ?? error,
      );
      logger.warn("[v1 evals] eval run group target failed to launch", {
        projectId,
        suiteId: body.suiteId,
        runGroupId,
        target: targetDto,
        error: failure.message,
      });
      entries.push({
        target: targetDto,
        status: "failed",
        error: failure,
      });
    }
  }

  return v1Resource(
    c,
    {
      runGroupId,
      suiteId: body.suiteId,
      idempotencyKey: groupKey,
      // DISCRIMINATED, not an optional-field soup: a caller decides severity
      // from one field instead of comparing counts and guessing.
      outcome:
        startedCount === 0 ? "failed" : failedCount > 0 ? "partial" : "started",
      startedCount,
      failedCount,
      targets: entries,
      // Deprecated mirrors of the FIRST started run, so scripts and readers
      // written against the single-run receipt keep working. Absent when
      // nothing started — there is no first run to mirror, and inventing one
      // would be worse than the field being missing.
      ...(entries.find((entry) => entry.status === "started")
        ? (() => {
            const first = entries.find((entry) => entry.status === "started")!;
            return {
              runId: first.runId,
              status: first.runStatus,
              servers: first.servers,
              environment: first.environment,
              caseUpsert: first.caseUpsert,
            };
          })()
        : {}),
    },
    202,
  );
});

// POST /v1/projects/:projectId/eval-suites
// Author-only: CREATE a runnable eval suite (suite + test cases) WITHOUT
// running it. Synchronous — validation/persistence errors surface here.
// Responds 201 with the suiteId. Distinct from POST /eval-runs (which creates
// AND detaches execution, responding 202 with a runId). No concurrency slot,
// no recorder, no execution.
evals.post("/projects/:projectId/eval-suites", async (c) => {
  const projectId = c.req.param("projectId");
  const rawBody = await readJsonObjectBody(c);
  const body = parseWithSchema(createEvalSuiteSchema, rawBody);
  const idempotencyKey = readIdempotencyKey(c);

  // Expand ergonomic tests into the strict run-schema element shape, then
  // re-validate against the source-of-truth schema. Use parseWithSchema so a
  // second-stage failure (for example, an invalid advancedConfig.toolChoice)
  // surfaces as a 400 VALIDATION_ERROR rather than an uncaught ZodError → 500.
  const normalizedTests = parseWithSchema(
    RunEvalsRequestSchema.shape.tests,
    normalizeCreateTestsToRunTests(
      body.tests,
      { model: body.model, provider: body.provider },
      vocabularyOf(c),
    ),
  );
  // The run schema names no `source` and strips it, so each validated item's
  // source goes back on its test here. `POST /eval-runs` takes none.
  const authoredTests = normalizedTests.map((test, index) => {
    const source = body.tests[index]?.source;
    return source === undefined ? test : { ...test, source };
  });

  // Reject unrunnable models up front, with a pointer to valid ids — same
  // gate the async run path applies.
  assertInlineTestModelsValid(normalizedTests, undefined);

  const convexAuthToken = await getConvexBearerForRequest(c);
  const serverIds = body.serverIds;
  const serverNames = body.serverNames;

  const { manager } = await createAuthorizedManager(
    callerContextFromHono(c),
    convexAuthToken,
    projectId,
    serverIds,
    WEB_CALL_TIMEOUT_MS,
    undefined,
    undefined,
    {
      serverNames,
      // v1 eval API has no host-persona input — no enterprise policy to
      // enforce; the issuer makes per-server XAA servers mint instead of
      // failing with 'Missing XAA issuer'.
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
    },
  );

  // Author-only is fully synchronous: the manager is only needed to resolve
  // and validate the server selection, so disconnect it before responding.
  try {
    const resolvedServerIds = resolveServerIdsOrThrow(serverIds, manager);
    const { convexClient } = createConvexClients(convexAuthToken);

    // Resolve the named clients BEFORE anything is authored, so an unknown or
    // ambiguous client name is a clean 404/400 with no half-created suite left
    // behind. The per-host `servers` picks are deliberately dropped for this
    // pass: they resolve against the suite's environment bindings, which do
    // not exist until the suite is written. The real resolution runs below.
    let preResolvedHosts:
      Array<{ namedHostId: string; selectedServerIds?: string[] }> | undefined;
    if (body.hosts?.length) {
      await resolveHostAttachments(
        convexClient,
        projectId,
        { environment: {} },
        body.hosts.map(({ host }) => ({ host })),
      );
      // The same picks, resolved against this request's own servers: what a
      // suite born with its environment needs, since it gets no legacy
      // bindings to resolve them against later.
      if (serverNames && serverNames.length === resolvedServerIds.length) {
        preResolvedHosts = await resolveHostAttachments(
          convexClient,
          projectId,
          {
            environment: {
              serverBindings: serverNames.map((serverName, index) => ({
                serverName,
                projectServerId: resolvedServerIds[index],
              })),
            },
          } as SuiteDoc,
          body.hosts,
        );
      }
    }

    const { suiteId, caseUpsert } = await authorEvalSuite({
      ...(preResolvedHosts
        ? { environmentHostAttachments: preResolvedHosts }
        : {}),
      convexClient,
      tests: authoredTests,
      resolvedServerIds,
      persistedServerRefs: resolvedServerIds,
      serverNames,
      projectId,
      suiteId: null,
      suiteName: body.name,
      suiteDescription: body.description,
      passCriteria: body.passCriteria,
      suiteRerun: false,
      refreshSnapshot: false,
      // Unattended callers (the Slack bot) send this so a retried turn
      // re-authors the same suite instead of a second one.
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });

    // Attach the clients AFTER authoring: a per-host `servers` pick resolves
    // against the suite's environment bindings, which the write above is what
    // creates. Re-read for the same reason the PATCH route does.
    let attachedHostIds: string[] = [];
    const authoredSuite = body.hosts?.length
      ? await readSuiteInProject(
          convexAuthToken,
          projectId,
          suiteId,
          "authorized",
        )
      : null;
    if ((authoredSuite?.environmentIds?.length ?? 0) > 0) {
      // Born an environment suite on the requested client: nothing to attach.
      attachedHostIds = (preResolvedHosts ?? []).map((attachment) =>
        String(attachment.namedHostId),
      );
    } else if (body.hosts?.length) {
      const suite = authoredSuite!;
      const hostAttachments = await resolveHostAttachments(
        convexClient,
        projectId,
        suite,
        body.hosts,
      );
      try {
        await convexClient.mutation("testSuites:updateTestSuite" as any, {
          suiteId,
          hostAttachments,
        });
      } catch (error) {
        throw translateConvexWriteError(error);
      }
      attachedHostIds = hostAttachments.map((attachment) =>
        String(attachment.namedHostId),
      );
    }

    return v1Resource(
      c,
      {
        suiteId,
        name: body.name,
        servers: serverIds.map((id, index) => ({
          id,
          ...(serverNames?.[index] ? { name: serverNames[index] } : {}),
        })),
        hosts: attachedHostIds.map((id) => ({ id })),
        caseUpsert,
      },
      201,
    );
  } finally {
    await manager.disconnectAllServers().catch(() => {});
  }
});

// POST /v1/projects/:projectId/eval-suites/from-file
//
// Resolve or create a FILE-OWNED suite by declared id. Lookup is by
// `(projectId, declaredSuiteId)` and never by name. A UI-authored suite has
// no declared id, so this cannot claim it. Must be registered before
// `/:suiteId` so "from-file" is not captured as a suite id.
evals.post("/projects/:projectId/eval-suites/from-file", async (c) => {
  const projectId = c.req.param("projectId");
  const body = parseWithSchema(
    syncFileOwnedSuiteSchema,
    await readJsonObjectBody(c),
  );
  const token = await getConvexBearerForRequest(c);
  const { convexClient } = createConvexClients(token);
  let result: { created: boolean; suite: SuiteDoc | null };
  try {
    result = (await convexClient.mutation(
      "testSuites:resolveOrCreateFileOwnedSuite" as any,
      {
        projectId,
        ...(body.judge !== undefined ? { judge: body.judge } : {}),
        ...(body.codeEvaluators !== undefined
          ? { codeEvaluators: body.codeEvaluators }
          : {}),
        ...(body.scripts !== undefined ? { scripts: body.scripts } : {}),
        ...(body.grading !== undefined ? { grading: body.grading } : {}),
        declaredSuiteId: body.declaredSuiteId,
        name: body.name,
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        sourceHash: body.sourceHash,
        ...(body.provenance ? { provenance: body.provenance } : {}),
        ...(body.environment ? { environment: body.environment } : {}),
        ...(body.defaultConfig ? { defaultConfig: body.defaultConfig } : {}),
        ...(body.verdictPolicyVersion !== undefined
          ? { verdictPolicyVersion: body.verdictPolicyVersion }
          : {}),
        ...(body.verdictPolicyDefaults
          ? { verdictPolicyDefaults: body.verdictPolicyDefaults }
          : {}),
        ...(body.minIterations !== undefined
          ? { minIterations: body.minIterations }
          : {}),
        ...(body.defaultPassCriteria
          ? { defaultPassCriteria: body.defaultPassCriteria }
          : {}),
      },
    )) as { created: boolean; suite: SuiteDoc | null };
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  if (!result.suite) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "File-owned suite resolve returned no suite",
    );
  }
  const detail = await readSuiteDetail(
    token,
    projectId,
    String(result.suite._id),
    vocabularyOf(c),
    "authorized",
  );
  return v1Resource(
    c,
    { created: result.created, suite: detail },
    result.created ? 201 : 200,
  );
});

// GET /v1/projects/:projectId/eval-runs/:runId
// Run status + summary. Poll this until status is terminal
// (completed | failed | cancelled | timed_out).
evals.get("/projects/:projectId/eval-runs/:runId", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let run: RunDoc | null;
  try {
    run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  // The common insights envelope, DETAIL only (lists stay compact). Failure
  // to load it — including an authorization refusal for a caller who can see
  // the run but not its insights — omits the field rather than failing the
  // read: the run itself is the resource here.
  const [insights, resumeSelection] = await Promise.all([
    loadInsightsEnvelope("v1.evals", () =>
      convex.query("serverQuality:getEvalRunInsightsEnvelope" as any, {
        suiteRunId: runId,
      }),
    ),
    readRunResumeSelection(convex, runId),
  ]);

  return v1Resource(c, {
    ...toRunDto(run!),
    ...(insights ? { insights } : {}),
    // DETAIL only. The exact cases a resume of this terminal run would launch,
    // so a preview of "what the resume reruns" is the backend's own selection.
    ...(resumeSelection ? { resumeSelection } : {}),
    // DETAIL only, like `insights` — a suite's run list stays compact. Always
    // present, so a caller can read `judges.goalCompletion.status` without
    // first proving the field exists; `null` there means never requested.
    judges: toRunJudgesDto(run!),
  });
});

// GET /v1/projects/:projectId/eval-runs/:runId/compare
// This run against a baseline. `?baseRunId=` names one explicitly; omitting it
// selects the nearest earlier COMPLETED run in the same suite.
//
// Baseline resolution is server-side: `listEvalSuiteRuns` has no cursor, so a
// client walk cannot be bounded-correct, and the policy belongs beside the
// backend's other baseline resolvers.
//
// This calls an ACTION rather than a query — the diff hydrates trace blobs
// from storage, which a Convex query cannot do. Same reason
// `getTestSuiteRunDiff` is an action.
evals.get("/projects/:projectId/eval-runs/:runId/compare", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const rawBaseRunId = c.req.query("baseRunId");
  // Gated like a path id: it reaches the same `v.id(...)` validator, and an
  // unparseable one produced the same unclassifiable 500.
  //
  // An EMPTY value is absence, not a malformed id, and the difference is not
  // cosmetic. Every consumer of `baseRunId` below is truthiness-based
  // (`...(baseRunId ? … : {})`, `Boolean(baseRunId)` in the policy fallback,
  // the `details` payload), so `?baseRunId=` has always meant "no baseline
  // supplied — pick the previous completed run". Gating on `!== undefined`
  // alone turns that into a 404, and `sdk/src/platform/client.ts` drops only
  // `undefined` from a query object, so any caller threading an empty string
  // through `compareEvalRun` puts the bare key on the wire.
  const baseRunId =
    rawBaseRunId === undefined || rawBaseRunId === ""
      ? undefined
      : requireConvexIdShape(rawBaseRunId, "baseRunId", {
          scope: "v1.evals",
          notFoundMessage: "Eval run not found",
        });
  // The backend's OWN argument name, not a synonym, so the wire, this route
  // and the Convex call all read the same. Trimmed here because the backend
  // refuses a blank-after-trim SHA with `EVAL_COMPARE_BASELINE_INVALID`, and
  // a caller that interpolated an unset CI variable (`--baseline-sha
  // "$SHA"`) deserves that answer without a round trip.
  const rawBaseCommitSha = c.req.query("baseCommitSha");
  const baseCommitSha =
    rawBaseCommitSha === undefined ? undefined : rawBaseCommitSha.trim();

  // Guarded HERE **in addition to** the backend's own guard, not instead of
  // it. The backend guards because the Convex action is reachable directly;
  // this route guards so an HTTP caller gets the usage error without paying
  // for a round trip. Neither is allowed to win silently — they answer the
  // same 400 with the same meaning.
  if (baseRunId !== undefined && baseCommitSha !== undefined) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Pass either baseRunId or baseCommitSha, not both.",
    );
  }
  if (baseCommitSha !== undefined && baseCommitSha === "") {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "baseCommitSha must not be blank.",
    );
  }
  // Forwarded, not dropped: the SDK client sends it, and a silently ignored
  // knob is worse than an absent one. Parsed defensively — the action clamps
  // the range, so this only has to refuse non-numbers.
  const rawPreviewChars = c.req.query("previewChars");
  const previewChars =
    rawPreviewChars === undefined ? undefined : Number(rawPreviewChars);
  if (previewChars !== undefined && !Number.isFinite(previewChars)) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "previewChars must be a number",
    );
  }
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  // Fetch the compare run FIRST so an unauthorized or cross-project caller
  // gets a 404 from the cheap read, before the action does any work.
  let run: RunDoc | null;
  try {
    run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  let result: unknown;
  try {
    result = await convex.action("testSuites:compareTestSuiteRuns" as any, {
      compareRunId: runId,
      ...(baseRunId ? { baseRunId } : {}),
      ...(baseCommitSha ? { baseCommitSha } : {}),
      ...(previewChars !== undefined ? { previewChars } : {}),
    });
  } catch (error) {
    if (isConvexNotVisibleError(error)) {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
    }
    // An undeployed action answers 422 whatever status carried the refusal.
    if (isConvexFunctionMissing(error)) throw translateConvexWriteError(error);
    // Translated rather than rethrown. The action refuses a malformed
    // baseline selection with a structured `ConvexError` code, and a raw
    // rethrow would land on the v1 error boundary as a 500 + INTERNAL_ERROR
    // with the backend's message dropped — reporting the caller's usage error
    // as our outage, and paging for it. The translator maps both baseline
    // codes to 400 and keeps the message; anything it does not recognize
    // still answers 500, which is the honest outcome for a code we do not
    // know about.
    throw (
      translateConvexStatusError(error, EVAL_RUN_STATUS_READ) ??
      translateConvexWriteError(error)
    );
  }

  const envelope = (result ?? {}) as Record<string, unknown>;
  if (envelope.status === "baseline_not_found") {
    // 404 + a `details.reason`, following the CONCURRENT_RUN_LIMIT idiom.
    //
    // NOT 422: the pinned error-status fixture maps 422 to
    // FEATURE_NOT_SUPPORTED, and minting a new error code is a cross-repo
    // contract change this route does not get to make. The CLI keys on
    // `details.reason` and maps it to exit 3 (incomplete) — never exit 1,
    // which would report a regression nobody observed.
    return v1Error(
      c,
      "NOT_FOUND",
      baseRunId
        ? "The requested baseline run was not found, is not completed, or belongs to another suite."
        : baseCommitSha
          ? "No completed run in this suite was recorded against that commit SHA."
          : "No earlier completed run in this suite to compare against.",
      // A SHA that resolved to nothing is deliberately THIS, not one of the
      // two 400 baseline codes: exit 3 must keep meaning "we looked and
      // established nothing", distinct from "you asked for something
      // impossible". The requested SHA rides along so an archived CI log says
      // WHICH commit found no run.
      {
        reason: "BASELINE_NOT_FOUND",
        ...(baseRunId ? { baseRunId } : {}),
        ...(baseCommitSha ? { baseCommitSha } : {}),
      },
    );
  }

  const baselineSource = (envelope.baseline ?? {}) as Record<string, unknown>;
  const baseline: RunCompareBaseline = {
    // Falls back to what the REQUEST asked for, not to a literal. `baseline`
    // is an audit field — a caller reads it to learn HOW the baseline was
    // chosen — so publishing an explicitly named run as `previous_completed`
    // (which a deploy-order skew could cause) is worse than saying nothing.
    policy:
      baselineSource.policy === "commit_sha" ||
      (baselineSource.policy === undefined && Boolean(baseCommitSha))
        ? "commit_sha"
        : baselineSource.policy === "run" ||
            (baselineSource.policy === undefined && Boolean(baseRunId))
          ? "run"
          : baselineSource.policy === "previous_completed_same_environment"
            ? "previous_completed_same_environment"
            : "previous_completed",
    baseRunId: String(baselineSource.baseRunId ?? ""),
    // Echoed for `commit_sha` only. Read from the BACKEND's answer, falling
    // back to what the request asked for, so a mixed-version deployment that
    // resolved the SHA without echoing it still records which SHA was pinned
    // — the pinned contract requires a gate to record the source SHA, and an
    // audit trail that drops it on a version skew is not one.
    ...(baseCommitSha
      ? {
          baseCommitSha: String(baselineSource.baseCommitSha ?? baseCommitSha),
        }
      : {}),
    // `matchCount` is present ONLY when uniqueness could not be established;
    // absent means unambiguous. `matchCountTruncated` says the count is a
    // FLOOR rather than a total — including when it reads 1. They travel
    // together or not at all: publishing a truncated count without its flag
    // asserts a uniqueness nobody checked.
    ...(typeof baselineSource.matchCount === "number"
      ? { matchCount: baselineSource.matchCount }
      : {}),
    ...(typeof baselineSource.matchCount === "number" &&
    baselineSource.matchCountTruncated === true
      ? { matchCountTruncated: true }
      : {}),
  };

  return v1Resource(c, toRunCompareDto(envelope.diff, baseline));
});

// The run's insights routes (request, cancel, findings build) live in
// `./eval-run-insights.ts`.

// POST /v1/projects/:projectId/eval-runs/:runId/judge
// Request (or with force, re-request) LLM-as-judge grading of a finished run.
// SPENDS the org's model budget; 202 receipt, then poll the run detail's
// `judges.goalCompletion` rather than re-requesting. Same Convex mutation the
// in-app "Run judge" button uses, so role/limit/billing checks are identical.
evals.post("/projects/:projectId/eval-runs/:runId/judge", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let run: RunDoc | null;
  try {
    run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  // Like the insights endpoint: this SPENDS, so the body is VALIDATED rather
  // than coerced. A bodyless POST is the common case and stays valid; anything
  // else must parse and typecheck, because `{"force":"false"}` is a truthy
  // string and charging for a regeneration nobody asked for is the failure.
  const raw = await c.req.text();
  let body: unknown = {};
  if (raw.length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Request body must be valid JSON.",
      );
    }
  }
  const parsed = parseWithSchema(requestRunJudgeSchema, body);

  // The per-run override envelope. Sent ONLY when the caller asked for one:
  // `requestGoalCompletion` clears any previously persisted override when the
  // arg is absent, which is the semantic we want — re-grading without
  // re-stating an override returns to suite-config grading on its own.
  const override: Record<string, unknown> = {};
  if (parsed.enable !== undefined) override.enabled = parsed.enable;
  Object.assign(
    override,
    judgeRunOverride(parsed.model, parsed.modelSelection),
  );
  if (parsed.threshold !== undefined) override.threshold = parsed.threshold;

  try {
    await convex.mutation("goalCompletion:requestGoalCompletion" as any, {
      suiteRunId: runId,
      ...(parsed.scope ? { scope: parsed.scope } : {}),
      ...(parsed.force === true ? { force: true } : {}),
      ...(Object.keys(override).length > 0 ? { runOverride: override } : {}),
    });
  } catch (error) {
    throw translateConvexError(error, { resource: "Eval run judge" });
  }
  return v1Resource(c, { runId, projectId, status: "pending" }, 202);
});

// POST /v1/projects/:projectId/eval-runs/:runId/cancel
// Cancel an in-flight run. Reuses the existing `cancelTestSuiteRun` mutation
// (marks the run + its pending/running iterations cancelled); the runner polls
// run status every ~2s and aborts in-flight requests on its own. Idempotent on
// an already-cancelled run; 409 on a run that already finished.
evals.post("/projects/:projectId/eval-runs/:runId/cancel", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);

  let run: RunDoc | null;
  try {
    run = await readClient.query("testSuites:getTestSuiteRun" as any, {
      runId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  const status = String(run!.status);
  // Already cancelled → no-op success (safe to retry a cancel).
  if (status === "cancelled") {
    return v1Resource(c, toRunDto(run!));
  }
  // Completed/failed runs can't be cancelled — surface a clear 409.
  if (isEvalRunTerminalStatus(status)) {
    throw new WebRouteError(
      409,
      ErrorCode.VALIDATION_ERROR,
      `Cannot cancel a run that already ${status}`,
    );
  }

  const { convexClient } = createConvexClients(token);
  try {
    await convexClient.mutation("testSuites:cancelTestSuiteRun" as any, {
      runId,
    });
  } catch (error) {
    // The one refusal the mutation raises as a BARE `Error`, with no code for
    // the translator to read: the run was not in a cancellable state when the
    // write landed. Uncaught it becomes a 500 ("Eval run write rejected by the
    // platform"), which reports our own outage for a run that simply finished.
    //
    // Two ways to get here, and both are the caller's answer rather than ours:
    // the run settled in the gap between the read above and this write, or it
    // sits in a state the read's terminal set does not name (`setup_failed`,
    // `skipped`). Same 409 the pre-check raises, so a caller sees one shape.
    const message = error instanceof Error ? error.message : "";
    const notCancellable = /Cannot cancel run with status: (\w+)/.exec(message);
    if (notCancellable) {
      throw new WebRouteError(
        409,
        ErrorCode.VALIDATION_ERROR,
        `Cannot cancel a run that already ${notCancellable[1]}`,
      );
    }
    // The WRITE translator: its other refusals are coded ConvexErrors — a run
    // that finished between the read above and here is a CONFLICT, not an
    // outage.
    throw translateConvexError(error, {
      resource: "Eval run",
      notFoundMessage: "Eval run not found",
    });
  }

  // Re-read so the response reflects the cancelled terminal state.
  const updated = await readClient
    .query("testSuites:getTestSuiteRun" as any, { runId })
    .catch(() => null);
  return v1Resource(c, toRunDto((updated ?? run)!));
});

// ── Rerun failed cases ──────────────────────────────────────────────────────
//
// Replay a finished run narrowed to the cases that did not pass there. The
// BACKEND picks the cases (`startTestSuiteRun` with `rerunScope:
// 'failed_cases'`): any case with a trial that is not completed+passed, with
// cancelled and skipped trials not counting. The preview reports that same
// selection before anything spends. The new run is stamped `rerunOfRunId` +
// `rerunScope`, and because its pass rate is biased by that selection it never
// becomes the suite's latest run, a trend point, or a baseline.

const rerunEvalRunSchema = z
  .object({
    scope: z.literal("failed_cases"),
    notes: z.string().optional(),
    idempotencyKey: z.string().min(1).max(256).optional(),
  })
  .strict();

function toRerunPreviewDto(raw: RunDoc) {
  const counts = (value: unknown): Record<string, number> =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>).filter(
            (entry): entry is [string, number] => typeof entry[1] === "number",
          ),
        )
      : {};
  return {
    runId: String(raw.runId),
    suiteId: String(raw.suiteId),
    scope: "failed_cases" as const,
    sourceStatus: String(raw.sourceStatus),
    sourceTerminal: raw.sourceTerminal === true,
    totalCaseCount: Number(raw.totalCaseCount ?? 0),
    selectedCaseCount: Number(raw.selectedCaseCount ?? 0),
    selectedCaseIds: Array.isArray(raw.selectedCaseIds)
      ? raw.selectedCaseIds.map(String)
      : [],
    reasons: counts(raw.reasons),
    excluded: counts(raw.excluded),
    rerunnable: raw.rerunnable === true,
  };
}

async function readRerunPreview(
  token: string,
  runId: string,
  projectId: string,
) {
  let preview: RunDoc | null;
  try {
    preview = await createConvexClient(token).query(
      "testSuites:getRerunPreview" as any,
      { runId },
    );
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(preview, projectId, "Eval run");
  return toRerunPreviewDto(preview!);
}

// GET /v1/projects/:projectId/eval-runs/:runId/rerun-preview
// What `POST …/rerun` with `scope: "failed_cases"` would execute. Read-only.
evals.get("/projects/:projectId/eval-runs/:runId/rerun-preview", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const token = await getConvexBearerForRequest(c);
  return v1Resource(c, await readRerunPreview(token, runId, projectId));
});

// POST /v1/projects/:projectId/eval-runs/:runId/rerun
// Launch the rerun. 202 with the new run's id; 409 when the source is still in
// flight or nothing in it qualifies (`details.reason` names which).
evals.post("/projects/:projectId/eval-runs/:runId/rerun", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const headerIdempotencyKey = readIdempotencyKey(c);
  const body = parseWithSchema(rerunEvalRunSchema, await readJsonObjectBody(c));
  // Same precedence as the run launch: the header wins over a body value.
  const idempotencyKey = headerIdempotencyKey ?? body.idempotencyKey;
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);

  // Refused at the door, before a server is connected or a slot is taken. The
  // launch mutation makes the same decision again; this only spares the
  // caller a connection cycle for an answer that is already known.
  const preview = await readRerunPreview(token, runId, projectId);
  const refusal = rerunPreviewRefusal(preview);
  if (refusal) throw refusal;

  const sourceRun = await readSourceRun(token, projectId, runId);
  const suiteId = String(sourceRun.suiteId);

  // The servers the SOURCE run executed against — the same derivation the
  // description-experiment arms use for their snapshot replays.
  const snapshot = (sourceRun as { configSnapshot?: Record<string, unknown> })
    .configSnapshot;
  const envRef = snapshot?.environmentRef as
    { environmentId?: string } | undefined;
  const namedHostId =
    (typeof sourceRun!.namedHostId === "string"
      ? (sourceRun!.namedHostId as string)
      : undefined) ??
    (typeof snapshot?.namedHostId === "string"
      ? snapshot.namedHostId
      : undefined);
  const servers = await resolveLaunchServers({
    convexAuthToken: token,
    projectId,
    suiteId,
    suiteReadPhase: "authorized",
    requestedEnvironmentId: envRef?.environmentId,
    namedHostId,
    requestedServerIds: [],
    requestedServerNames: undefined,
  });
  const runHostConfig = await loadSuiteHostConfig(
    readClient,
    suiteId,
    namedHostId ?? servers.environmentLaunch?.hostId,
  );

  const slotKey = orgConcurrencyKey(c);
  if (!tryAcquireRunSlot(slotKey)) {
    return v1Error(
      c,
      "RATE_LIMITED",
      `Too many concurrent eval runs (max ${MAX_CONCURRENT_RUNS}). Wait for an active run to finish.`,
      {
        reason: "CONCURRENT_RUN_LIMIT",
        maxConcurrentRuns: MAX_CONCURRENT_RUNS,
      },
    );
  }
  let released = false;
  const releaseSlotOnce = () => {
    if (!released) {
      released = true;
      releaseRunSlot(slotKey);
    }
  };

  try {
    const launched = await launchEvalRun({
      callerContext: callerContextFromHono(c),
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
      projectId,
      convexAuthToken: token,
      vocabulary: vocabularyOf(c),
      hostConfig: runHostConfig,
      launchContext: readLaunchContext(c),
      body: {
        suiteId,
        tests: [] as PublicInlineTest[],
        replayedFromRunId: runId,
        useCurrentSuiteConfig: false,
        rerunOfRunId: runId,
        rerunScope: body.scope,
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
      suiteRerun: true,
      accountSource: {
        runId: sourceRun!.accountsAtRun?.some((entry: { cases?: unknown[] }) => entry.cases?.length) ? runId : undefined,
        caseIds: preview.selectedCaseIds.length ? preview.selectedCaseIds : undefined,
      },
      environmentId: servers.environmentId,
      environmentLaunch: servers.environmentLaunch,
      serverIds: servers.serverIds,
      serverNames: servers.serverNames,
      onSettled: releaseSlotOnce,
    });

    return v1Resource(
      c,
      {
        runId: launched.runId,
        suiteId: launched.suiteId,
        status: launched.status,
        ...(launched.deduped ? { deduped: true } : {}),
        rerunOfRunId: runId,
        rerunScope: body.scope,
        servers: launched.servers,
        environment: launched.environment,
      },
      202,
    );
  } catch (error) {
    releaseSlotOnce();
    // The rerun refusals are already route errors (`startSuiteRunWithRecorder`
    // translates them); an import refusal is the caller's to fix as well.
    throw translateImportIneligibleError(error) ?? error;
  }
});

// ── Gate waivers ────────────────────────────────────────────────────────────
//
// An audited, time-boxed override of a run's release gate. Three routes, and
// the shape of each is decided by one rule from the Lane E charter: "no silent
// or permanent waiver."
//
// NOTHING HERE TOUCHES `run.result`. The run keeps its honest verdict and the
// waiver is a separate record, because two independent computations read that
// verdict — the backend derives a GitHub Check Run conclusion from the
// persisted run, and the CLI recomputes its own gate client-side from these
// same public GETs. Flipping the persisted result would green both with no
// trace of why, which is the definition of a silent waiver.
//
// AUTHORIZATION IS THE CONVEX MUTATION'S, not these handlers'. There is no
// tier check in this file on purpose: a second copy of the rule here would be
// a second thing to keep correct, and the one that matters is the one that
// runs closest to the data.

/**
 * Body for `POST …/eval-runs/:runId/gate-waivers`.
 *
 * STRICT, like every other v1 write body: a non-strict object silently strips
 * unknown keys and answers 200 for a request that did something other than
 * what the caller wrote — a known bug class in this router, and a bad one on a
 * route whose whole job is to be an auditable record.
 *
 * Deliberately NOT semantically validated beyond the types. A blank reason, a
 * 501-character one, an expiry in the past, an expiry a year out — all five are
 * refusals the platform raises with `gate_waiver_*` codes and customer-facing
 * copy it wrote, and a zod rule firing first would replace that copy with a
 * generic validation error on exactly the boundary cases where the specific
 * message is the useful part. Type errors are still ours: `expiresAt` must be
 * a finite number before it can mean an instant at all.
 */
const gateWaiverCreateSchema = z.strictObject({
  reason: z.string(),
  expiresAt: z.number().finite(),
});

/** The waiver DTO, projected field by field. */
function toGateWaiverDto(waiver: Record<string, any> | null | undefined) {
  if (!waiver) return null;
  return {
    id: String(waiver.id),
    suiteId: String(waiver.suiteId),
    runId: waiver.runId ? String(waiver.runId) : null,
    reason: String(waiver.reason ?? ""),
    expiresAt: waiver.expiresAt,
    createdAt: waiver.createdAt,
    createdBy: String(waiver.createdBy ?? ""),
    // `null`, never absent: a deleted user must not make a waiver look
    // authorless, and a caller reading "who waived this" needs to be able to
    // tell "we could not resolve them" from "the field is missing".
    createdByEmail:
      typeof waiver.createdByEmail === "string" ? waiver.createdByEmail : null,
    revokedAt: typeof waiver.revokedAt === "number" ? waiver.revokedAt : null,
    revokedBy: waiver.revokedBy ? String(waiver.revokedBy) : null,
    active: waiver.active === true,
    policySnapshot:
      waiver.policySnapshot &&
      typeof waiver.policySnapshot.minimumPassRate === "number"
        ? { minimumPassRate: waiver.policySnapshot.minimumPassRate }
        : null,
  };
}

/** The shared `{ status, republishedChecks, waiver }` write envelope. */
function toGateWaiverWriteDto(result: Record<string, any>) {
  return {
    status: String(result.status),
    republishedChecks:
      typeof result.republishedChecks === "number"
        ? result.republishedChecks
        : 0,
    waiver: toGateWaiverDto(result.waiver),
  };
}

/**
 * `notFoundMessage` names BOTH addressable things on purpose. The platform
 * deliberately answers a missing waiver with the same string as a missing run,
 * so these endpoints cannot become an existence oracle over waiver ids —
 * naming only one of them here would undo that by telling a caller which of
 * the two they got wrong.
 */
const GATE_WAIVER_TRANSLATE_OPTIONS = {
  resource: "Gate waiver",
  notFoundMessage: "Eval run or gate waiver not found",
  fallbackMessage: "Gate waiver rejected by the platform",
} as const;

/**
 * What the DELETE route answers when the `:waiverId` segment cannot name this
 * run's waiver — either because the run's active waiver is a different one, or
 * because the segment is not a Convex id at all. One string for both, so the
 * shape gate does not become the existence oracle the rest of this surface
 * avoids.
 */
const GATE_WAIVER_NOT_FOUND_FOR_RUN = "Gate waiver not found for this run";

// POST /v1/projects/:projectId/eval-runs/:runId/gate-waivers
// Grant a waiver. 201 on a new one; 409 when one is already in force.
evals.post("/projects/:projectId/eval-runs/:runId/gate-waivers", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const body = parseWithSchema(
    gateWaiverCreateSchema,
    await readJsonObjectBody(c),
  );
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);

  let run: RunDoc | null;
  try {
    run = await readClient.query("testSuites:getTestSuiteRun" as any, {
      runId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  let result: Record<string, any>;
  try {
    result = await createConvexClients(token).convexClient.mutation(
      "gateWaivers:createGateWaiver" as any,
      { runId, reason: body.reason, expiresAt: body.expiresAt },
    );
  } catch (error) {
    throw translateConvexError(error, GATE_WAIVER_TRANSLATE_OPTIONS);
  }

  const dto = toGateWaiverWriteDto(result);
  // A CONFLICT, not a failure — the platform reports the EXISTING waiver
  // rather than granting a second one, because two active waivers over one run
  // would make "which reason is on the check" a race. 409 so a caller can tell
  // "yours was recorded" from "someone else's already was", and the body
  // carries the one in force so they can read whose it is.
  if (dto.status === "conflict") {
    return v1Resource(c, dto, 409);
  }
  return v1Resource(c, dto, 201);
});

// GET /v1/projects/:projectId/eval-runs/:runId/gate-waivers
// The waiver in force over this run, or null.
//
// `run.view`, not the manage tier: a waiver only its grantors can see is not a
// visible waiver, and visibility is half of what the charter asks for.
//
// `eval gate` does NOT call this. The run projection already carries
// `gateWaiver`, so the gating path folds a waiver in without a second round
// trip; this is the explicit read, for asking the question on its own.
evals.get("/projects/:projectId/eval-runs/:runId/gate-waivers", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let run: RunDoc | null;
  try {
    run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval run not found"),
    );
  }
  requireProjectMatch(run, projectId, "Eval run");

  let waiver: Record<string, any> | null;
  try {
    waiver = await convex.query("gateWaivers:getActiveWaiverForRun" as any, {
      runId,
    });
  } catch (error) {
    if (isConvexNotVisibleError(error)) {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
    }
    // A tier denial here still has to keep its 403 rather than becoming a 500,
    // and the write translator is the only thing that knows how to read the
    // backend's `kind: 'forbidden'` shape. Nothing is written on this path;
    // the name is about which error vocabulary it speaks, not about the verb.
    throw (
      translateConvexStatusError(error, EVAL_RUN_STATUS_READ) ??
      translateConvexError(error, GATE_WAIVER_TRANSLATE_OPTIONS)
    );
  }

  return v1Resource(c, { waiver: toGateWaiverDto(waiver) });
});

// DELETE /v1/projects/:projectId/eval-runs/:runId/gate-waivers/:waiverId
// Revoke a waiver, putting the gate back.
//
// IDEMPOTENT and 200 either way: `already_revoked` is the SUCCESS answer for a
// second call, and it reports the original revocation rather than restamping
// it — turning that into an error would push callers toward a retry loop that
// can only ever overwrite the record of who actually ended the waiver.
evals.delete(
  "/projects/:projectId/eval-runs/:runId/gate-waivers/:waiverId",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const waiverId = requireConvexIdParam(c, "waiverId", {
      scope: "v1.evals",
      notFoundMessage: GATE_WAIVER_NOT_FOUND_FOR_RUN,
    });
    const token = await getConvexBearerForRequest(c);
    const readClient = createConvexClient(token);

    let run: RunDoc | null;
    try {
      run = await readClient.query("testSuites:getTestSuiteRun" as any, {
        runId,
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval run not found"),
      );
    }
    requireProjectMatch(run, projectId, "Eval run");

    // A PRE-WRITE consistency check, and only where it can be decided.
    //
    // The path names a run and a waiver, but the mutation authorizes against
    // the WAIVER's suite — the run is scope context. So when the run's own
    // active waiver is known and is a DIFFERENT one, the caller has addressed
    // this waiver through the wrong run and the answer is a refusal.
    //
    // Deliberately before the write. The obvious shape — revoke, then notice
    // the mismatch, then answer 404 — performs the destructive act it is
    // refusing and reports it as not-found, which is worse than not checking
    // at all.
    //
    // It is a partial check and that is stated rather than hidden: when the
    // run carries no active waiver, the named one may be an expired or already
    // revoked waiver of THIS run (both legitimate to revoke — the audit trail
    // distinguishes "this was wrong" from "this ran out") or one belonging
    // elsewhere, and nothing readable here separates the two. That case goes
    // to the mutation, which is the component that owns the decision.
    const activeWaiverId = run?.gateWaiver?.id
      ? String(run.gateWaiver.id)
      : null;
    if (activeWaiverId !== null && activeWaiverId !== waiverId) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        GATE_WAIVER_NOT_FOUND_FOR_RUN,
      );
    }

    let result: Record<string, any>;
    try {
      result = await createConvexClients(token).convexClient.mutation(
        "gateWaivers:revokeGateWaiver" as any,
        { waiverId },
      );
    } catch (error) {
      throw translateConvexError(error, GATE_WAIVER_TRANSLATE_OPTIONS);
    }

    return v1Resource(c, toGateWaiverWriteDto(result));
  },
);

// GET /v1/projects/:projectId/eval-runs/:runId/decision-summary?cursor=&limit=
//
// THE FIRST THING TO READ ABOUT A FINISHED RUN. One versioned object: the
// verdict, the population its counts are in, the run's own authoritative
// `EvalVerdictDecision` when it has one, and one page of per-trial diagnostics
// with the user-value chain, the first failed stage, the failure category and a
// typed pointer at the evidence.
//
// ADDITIVE. Every existing run/iteration field is untouched — this composes the
// same two reads a caller would otherwise make by hand, and the composing is
// the point: doing it in three clients produced three readings of one run.
//
// The verdict is COPIED from the run, never recomputed here. Under policy v2
// `verdictSummary` is the only authority for the verdict, the rates, the
// validity phase and the per-case aggregation; the iterations below are
// evidence UNDER that decision and are never counted as cases.
evals.get(
  "/projects/:projectId/eval-runs/:runId/decision-summary",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const summaryVocabulary = vocabularyOf(c);
    const limit = parseDecisionSummaryLimit(c.req.query("limit"));
    // `null`, not `undefined`, and the difference is the completeness claim: a
    // request that carried a cursor has already skipped rows, so whatever it gets
    // back cannot be the run's complete failure list however short it is.
    const cursor = c.req.query("cursor") ?? null;
    const convex = createConvexClient(await getConvexBearerForRequest(c));

    let run: RunDoc | null;
    let page: { page: IterationDoc[]; isDone: boolean; continueCursor: string };
    let creditRecovery: CreditRecovery | undefined;
    let scopeVerified = false;
    try {
      run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
      requireProjectMatch(run, projectId, "Eval run");
      scopeVerified = true;
      const readPage = (numItems: number, pageCursor: string | null) =>
        convex.query("testSuites:listTestSuiteRunIterations" as any, {
          runId,
          paginationOpts: { numItems, cursor: pageCursor },
        });
      page = await readPage(limit, cursor);
      // A credit stop records its step only on the refused trial, and the run
      // record has no recovery field. A page of skipped trials without that
      // trial reads the run's first page for it, as `readEvalRunCreditRecovery`
      // does, so its next action does not depend on where the page split.
      const recoveryOf = (docs: IterationDoc[]) =>
        creditRecoveryOfIterations(
          docs.map((doc) =>
            toInfraErrorProjection(doc.infraError, doc.metadata),
          ),
        );
      const pageDocs = page.page ?? [];
      if (
        pageDocs.some((doc) => doc.status === "skipped") &&
        !recoveryOf(pageDocs)
      ) {
        // The requested page is already loaded and scoped, so a failed lookup
        // costs only the credit step; the trial keeps its default next action.
        try {
          const firstPage: { page: IterationDoc[] } = await readPage(
            DECISION_SUMMARY_MAX_LIMIT,
            null,
          );
          creditRecovery = recoveryOf(firstPage.page ?? []);
        } catch (error) {
          logger.warn("[v1.evals] credit recovery lookup failed", {
            scope: "v1.evals",
            detail: redactForLog(error),
          });
        }
      }
    } catch (error) {
      throw translateConvexReadError(error, {
        ...scopedEvalReadOptions("Eval run not found"),
        redactedIsRefusal: !scopeVerified,
      });
    }

    const complete = decisionSummaryPageIsComplete({
      requestCursor: cursor,
      isDone: page.isDone,
    });
    return v1Resource(
      c,
      buildEvalRunDecisionSummaryResponse({
        projectId,
        // The PUBLIC projections, not the documents: `toRunDto` has already
        // refused a verdict decision that does not validate and `toIterationDto`
        // has already quarantined an unverifiable stage chain. Assembling from
        // the raw rows would route around both.
        run: toRunDto(run!),
        // Arrow, never a bare `.map(toIterationDto)`: `map` passes the INDEX
        // as the second argument, which would have become the vocabulary.
        iterations: (page.page ?? []).map((iteration) =>
          toIterationDto(iteration, summaryVocabulary),
        ),
        page: {
          complete,
          ...(page.isDone ? {} : { nextCursor: page.continueCursor }),
        },
        ...(creditRecovery ? { creditRecovery } : {}),
      }),
    );
  },
);

// GET /v1/projects/:projectId/eval-runs/:runId/iterations?cursor=&limit=
// Per-iteration results: tool calls, structured token usage, latency.
evals.get("/projects/:projectId/eval-runs/:runId/iterations", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = evalIdParam(c, "runId", "Eval run");
  const limit = Math.min(
    Math.max(Number(c.req.query("limit") ?? 50) || 50, 1),
    200,
  );
  const cursor = c.req.query("cursor") ?? null;
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let run: RunDoc | null;
  let page: { page: IterationDoc[]; isDone: boolean; continueCursor: string };
  let scopeVerified = false;
  try {
    run = await convex.query("testSuites:getTestSuiteRun" as any, { runId });
    requireProjectMatch(run, projectId, "Eval run");
    scopeVerified = true;
    page = await convex.query("testSuites:listTestSuiteRunIterations" as any, {
      runId,
      paginationOpts: { numItems: limit, cursor },
    });
  } catch (error) {
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions("Eval run not found"),
      redactedIsRefusal: !scopeVerified,
    });
  }
  const listVocabulary = vocabularyOf(c);
  return v1PageJson(
    c,
    (page.page ?? []).map((iteration) =>
      toIterationDto(iteration, listVocabulary),
    ),
    page.isDone ? undefined : page.continueCursor,
  );
});

// GET /v1/projects/:projectId/eval-runs/:runId/iterations/:iterationId/trace
// Full trace envelope (messages + spans) for one iteration.
evals.get(
  "/projects/:projectId/eval-runs/:runId/iterations/:iterationId/trace",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const iterationId = evalIdParam(c, "iterationId", "Eval iteration");
    // Held rather than inlined: the same bearer authorizes the read AND names
    // the human in the audit row below (see services/eval-trace-access-audit).
    const convexAuthToken = await getConvexBearerForRequest(c);
    const convex = createConvexClient(convexAuthToken);

    let trace: unknown;
    let scopeVerified = false;
    try {
      const [run, iteration] = await Promise.all([
        convex.query("testSuites:getTestSuiteRun" as any, { runId }),
        convex.query("testSuites:getTestIteration" as any, { iterationId }),
      ]);
      requireProjectMatch(run, projectId, "Eval run");
      if (
        !iteration ||
        String((iteration as IterationDoc).suiteRunId ?? "") !== runId
      ) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          "Eval iteration not found",
        );
      }
      scopeVerified = true;
      trace = await convex.action("testSuites:getTestIterationBlob" as any, {
        iterationId,
      });
      // The iteration owns the execution snapshot. A blob may be read after
      // the client switches profiles or a different Inspector release ships.
      if (trace && typeof trace === "object" && !Array.isArray(trace)) {
        const metadata = (iteration as IterationDoc).metadata;
        trace = {
          ...trace,
          ...(typeof metadata?.runUnloadedToolCalls === "boolean"
            ? { runUnloadedToolCalls: metadata.runUnloadedToolCalls }
            : {}),
          ...(typeof metadata?.engineVersion === "string"
            ? { engineVersion: metadata.engineVersion }
            : {}),
        };
      }
    } catch (error) {
      throw translateConvexReadError(error, {
        ...scopedEvalReadOptions("Eval iteration not found"),
        redactedIsRefusal: !scopeVerified,
      });
    }
    if (trace === null || trace === undefined) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        "Trace is not available for this iteration",
        { reason: "TRACE_NOT_AVAILABLE" },
      );
    }
    // Artifact links only as signed `/web/artifact` links (MJ-005).
    trace = withPublicTraceArtifactLinks(trace);
    // AFTER the read resolves and after the 404s, so a row means a transcript
    // actually left the product.
    //
    // DETACHED, not awaited: bookkeeping must not sit on the critical path of
    // a read that already succeeded, or a stalled audit backend shows up as a
    // slow `/trace`. Safe to float because `recordEvalIterationRead` swallows
    // its own failures — there is no rejection to go unhandled — and it bounds
    // its own request.
    void recordEvalIterationRead({
      convexAuthToken,
      iterationId,
      mode: "trace",
      traceBytes: measureTraceBytes(trace),
    });
    return v1Resource(c, trace);
  },
);

// GET /v1/projects/:projectId/eval-runs/:runId/iterations/:iterationId/steps
// One row per authored step, in order, with status + reason + evidence — the
// public mirror of the fail-fast step engine. Verdicts come from the persisted
// `metadata.stepResults`; evidence (screenshots/video/widget tool calls) from
// the resolved trace envelope. Unlike `/trace`, a missing trace is NOT a 404:
// step verdicts still return, just without evidence.
evals.get(
  "/projects/:projectId/eval-runs/:runId/iterations/:iterationId/steps",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const iterationId = evalIdParam(c, "iterationId", "Eval iteration");
    const convexAuthToken = await getConvexBearerForRequest(c);
    const convex = createConvexClient(convexAuthToken);

    let iteration: IterationDoc | null;
    try {
      const [run, iter] = await Promise.all([
        convex.query("testSuites:getTestSuiteRun" as any, { runId }),
        convex.query("testSuites:getTestIteration" as any, { iterationId }),
      ]);
      requireProjectMatch(run, projectId, "Eval run");
      iteration = iter as IterationDoc | null;
      if (!iteration || String(iteration.suiteRunId ?? "") !== runId) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          "Eval iteration not found",
        );
      }
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval iteration not found"),
      );
    }

    const snapshot = (iteration.testCaseSnapshot ?? {}) as Record<string, any>;
    // Reconstruct legacy snapshots (promptTurns / query / probeConfig with no
    // persisted steps) via the shared helper so the Steps view isn't empty for
    // pre-migration iterations. internalCaseToSteps no-ops when steps exist.
    const steps: TestStep[] = internalCaseToSteps(snapshot as CaseDoc);

    // Evidence is best-effort: the trace blob may be absent (still-running or
    // never-persisted iteration). Verdicts from metadata still return.
    //
    // WHICH of those two happened is reported, because the swallow below cannot
    // tell a refusal from a broken blob loader — production redacts both to
    // "Server Error" — and an unreported swallow makes a blob-store outage look
    // exactly like an iteration that recorded no evidence. `"resolved"` means
    // the evidence read completed (it may still have found nothing);
    // `"unavailable"` means it failed and the verdicts below are all there is.
    let envelope: Record<string, unknown> | undefined;
    let evidence: "resolved" | "unavailable" = "resolved";
    try {
      const trace = await convex.action(
        "testSuites:getTestIterationBlob" as any,
        { iterationId },
      );
      if (trace && typeof trace === "object") {
        envelope = trace as Record<string, unknown>;
      }
    } catch (error) {
      // The envelope is OPTIONAL here — verdicts still return without it — so
      // a refusal leaves `envelope` undefined rather than failing the read.
      // `classifyConvexReadError`, not `translateConvexReadError`: the
      // translator logs and captures on its way to a response, and this call
      // is not producing one.
      //
      // `redacted` IS swallowed, and it has to be, because matching on
      // `membership` alone makes this whole block dead code in production. The
      // refusal it is written for — `resolveAuthorizedIterationBlob`'s
      // "Iteration not found or unauthorized" — is a plain Error, so
      // production Convex redacts it to "[Request ID: …] Server Error" and it
      // classifies as `redacted`, not `membership`. Swallowing only the
      // unredacted shapes means the documented best-effort behaviour holds in
      // dev and answers 500 in prod, which is the same message-matching trap
      // this file's id gate exists to get out of.
      //
      // Safe to read the redaction as a refusal HERE, and only here, for the
      // reason `redactedIsRefusal` names on the read translator: the two reads
      // above already established that this caller may see this iteration, so
      // there is no existence oracle left to leak and nothing the caller must
      // be told. What it costs is one genuine blob-loader crash reported as
      // "verdicts only" instead of a 500 — on a response that is otherwise
      // complete — and what it buys is that the degradation path works at all.
      // A transport failure (`fetch failed`, a timeout) classifies `upstream`,
      // never `redacted`, so a real outage still throws.
      const failure = classifyConvexReadError(error);
      if (
        failure.kind !== "membership" &&
        failure.kind !== "invalid-argument" &&
        failure.kind !== "redacted"
      ) {
        throw translateConvexStatusError(error, { scope: "v1.evals" }) ?? error;
      }
      // Counted, not silent: this is now the branch that hides a broken blob
      // loader, so it needs the same rate-alertable footprint the id gate has.
      // `logger.warn` does not capture, so a suite-wide read loop costs no
      // Sentry events.
      logger.warn("[v1.evals] iteration evidence unavailable", {
        scope: "v1.evals",
        kind: failure.kind,
        detail: redactForLog(error),
      });
      evidence = "unavailable";
    }

    const assembled = assembleStepResults(
      steps,
      iteration.metadata as
        { stepResults?: any[]; skippedSteps?: any[] } | undefined,
      envelope as Parameters<typeof assembleStepResults>[2],
    );
    // Unlike `/trace`, a missing envelope is not a 404 here — verdicts still
    // return — so `traceBytes` is present only when evidence was actually
    // resolved, and its absence is how the row says "verdicts only".
    // Detached for the same reason as the `/trace` site above.
    void recordEvalIterationRead({
      convexAuthToken,
      iterationId,
      mode: "steps",
      stepCount: assembled.length,
      traceBytes: measureTraceBytes(envelope),
    });
    // Not `v1PageJson`: the page carries the `evidence` discriminator alongside
    // `items`, which is the only thing distinguishing "the blob loader is down"
    // from "this iteration recorded nothing".
    return c.json({
      items: assembled.map(toStepResultDto),
      evidence,
    });
  },
);

// GET /v1/projects/:projectId/eval-suites/:suiteId/runs?limit=
// Recent runs for a suite, newest first.
evals.get("/projects/:projectId/eval-suites/:suiteId/runs", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const limit = Math.min(
    Math.max(Number(c.req.query("limit") ?? 25) || 25, 1),
    100,
  );
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let runs: RunDoc[];
  let suite: { projectId?: unknown } | null;
  let scopeVerified = false;
  try {
    suite = await convex.query("testSuites:getTestSuite" as any, { suiteId });
    requireProjectMatch(suite, projectId, "Eval suite");
    scopeVerified = true;
    runs = await convex.query("testSuites:listTestSuiteRuns" as any, {
      suiteId,
      limit,
    });
  } catch (error) {
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions("Eval suite not found"),
      redactedIsRefusal: !scopeVerified,
    });
  }
  return v1PageJson(c, (runs ?? []).map(toRunDto));
});

/**
 * Query for `GET …/eval-suites/{id}/revisions`.
 *
 * Coerced because query strings are strings, and `.int()` after coercion is
 * what rejects `1.5` and `abc` (which coerce to NaN) rather than handing Convex
 * a non-integer page size. An out-of-range `limit` is a 400 rather than a
 * silent clamp: a caller who asked for 500 rows and got 100 has no way to know
 * their page is short because of the cap rather than because the history ended.
 */
const suiteRevisionsQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** One committed settings edit, as the public API reports it. */
function toSuiteRevisionDto(row: Record<string, any>) {
  return {
    id: String(row._id),
    revisionNumber: row.revisionNumber,
    source: row.source,
    createdBy: row.createdBy ? String(row.createdBy) : null,
    createdByName: row.createdByName ?? null,
    createdAt: row.createdAt,
    note: row.note ?? null,
    changedFields: Array.isArray(row.changedFields)
      ? row.changedFields.map(String)
      : [],
    // Every write in ONE request shares this, so an edit that touched the
    // settings and the environments reads as one change rather than several.
    revisionGroupId: row.revisionGroupId ?? null,
    // CAPPED by the backend: the question is "did runs use this", and the
    // difference between 100 and 400 does not change the answer while counting
    // them all would make the list cost grow with the suite's history. The flag
    // is what stops a caller reading the cap as an exact count.
    pinnedRunCount:
      typeof row.pinnedRunCount === "number" ? row.pinnedRunCount : 0,
    pinnedRunCountCapped: row.pinnedRunCountCapped === true,
  };
}

// GET /v1/projects/:projectId/eval-suites/:suiteId/revisions?cursor=&limit=
//
// The suite's settings history, newest first: one entry per committed edit,
// with who made it, which fields moved, the note they left and how many runs
// were launched against it.
//
// NO SNAPSHOTS. A page of whole suite configurations is a large payload for a
// list nobody reads that way; this answers "what changed and when", and the
// before/after of one revision is a different question with a different cost.
evals.get("/projects/:projectId/eval-suites/:suiteId/revisions", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const rawLimit = c.req.query("limit");
  const rawCursor = c.req.query("cursor");
  const query = parseWithSchema(suiteRevisionsQuerySchema, {
    // An EMPTY query value means "not supplied", not "supplied as empty":
    // `?limit=` would otherwise coerce to 0 and be refused as out of range
    // for a request that asked for nothing in particular.
    ...(rawLimit !== undefined && rawLimit.trim() !== ""
      ? { limit: rawLimit }
      : {}),
    ...(rawCursor !== undefined && rawCursor.trim() !== ""
      ? { cursor: rawCursor }
      : {}),
  });
  const limit = query.limit ?? 25;
  const cursor = query.cursor ?? null;
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let page: {
    page: Array<Record<string, any>>;
    isDone: boolean;
    continueCursor: string;
  };
  let scopeVerified = false;
  try {
    // Project scope first, on the SUITE — the revision list is scoped by the
    // suite id alone, so the suite's project is checked against the path
    // before any revision is read.
    const suite: SuiteDoc | null = await convex.query(
      "testSuites:getTestSuite" as any,
      { suiteId },
    );
    requireProjectMatch(suite, projectId, "Eval suite");
    scopeVerified = true;
    page = await convex.query("testSuites:listSuiteRevisions" as any, {
      suiteId,
      paginationOpts: { numItems: limit, cursor },
    });
  } catch (error) {
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions("Eval suite not found"),
      redactedIsRefusal: !scopeVerified,
    });
  }

  return v1PageJson(
    c,
    (page.page ?? []).map(toSuiteRevisionDto),
    page.isDone ? undefined : page.continueCursor,
  );
});

// GET /v1/projects/:projectId/eval-suites/:suiteId/stage-analytics
//     ?from=&to=&runGroupId=&cursor=&limit=
//
// One materialized `EvalStageAnalyticsV1` document per RUN, newest completion
// first — where trials fell out of the user-value chain, and whether that
// differs by intent, by model, or by host.
//
// Each item is one run's COMPLETE document, and that is the whole read model:
// there is no cross-run merge here and none in the SDK, because averaging two
// funnels is not a funnel. A caller compares by rendering runs side by side
// under the contract's own parity rules, never by summing these rows.
//
// `from`/`to` are INCLUSIVE epoch milliseconds over the run's completion
// stamp, matching the Convex boundary exactly rather than inventing an ISO
// dialect this API has no other precedent for. Runs that never completed carry
// no stamp, sort last, and are excluded by any `from` bound.
//
// NOT backfilled: a run that terminalized before the materializer shipped has
// no row at all, and that absence is the honest "unmeasured" answer. It is
// never reported as a funnel of zeros.
const stageAnalyticsQuerySchema = z
  .object({
    // Coerced because query strings are strings; `.int()` after coercion is
    // what rejects `1.5` and `abc` (which coerce to NaN) rather than letting
    // Convex see a non-integer millisecond.
    from: z.coerce.number().int().min(0).optional(),
    to: z.coerce.number().int().min(0).optional(),
    runGroupId: z.string().trim().min(1).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .superRefine((query, ctx) => {
    // Rejected HERE as well as in Convex. The backend throws on an inverted
    // window rather than fail-softing to an empty page — an empty page would
    // read as "this suite has no analytics" and send the reader looking in the
    // wrong place — and a 400 at the edge names the bad parameter instead of
    // surfacing a backend error string.
    if (
      query.from !== undefined &&
      query.to !== undefined &&
      query.from > query.to
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["from"],
        message:
          "from must be less than or equal to to (inclusive epoch ms over runCompletedAt)",
      });
    }
  });

evals.get(
  "/projects/:projectId/eval-suites/:suiteId/stage-analytics",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    // An EMPTY query value means "not supplied", not "supplied as empty".
    // Without this, `?from=` coerces to `0` — a real lower bound, which
    // excludes every run that never recorded a completion stamp — so a request
    // that looks unfiltered would quietly narrow the population it reports on.
    // That is the one failure this whole contract is built against, so the
    // blank is dropped here rather than being given a meaning.
    const optionalQuery = (name: string): string | undefined => {
      const raw = c.req.query(name);
      if (raw === undefined) return undefined;
      return raw.trim() === "" ? undefined : raw;
    };
    const query = parseWithSchema(stageAnalyticsQuerySchema, {
      ...(optionalQuery("from") !== undefined
        ? { from: optionalQuery("from") }
        : {}),
      ...(optionalQuery("to") !== undefined ? { to: optionalQuery("to") } : {}),
      ...(optionalQuery("runGroupId") !== undefined
        ? { runGroupId: optionalQuery("runGroupId") }
        : {}),
      ...(optionalQuery("cursor") !== undefined
        ? { cursor: optionalQuery("cursor") }
        : {}),
      ...(optionalQuery("limit") !== undefined
        ? { limit: optionalQuery("limit") }
        : {}),
    });
    const limit = query.limit ?? 25;
    // `null`, never `undefined`: Convex pagination requires an explicit null
    // first cursor, and `undefined` would be dropped from the args object.
    const cursor = query.cursor ?? null;
    const convex = createConvexClient(await getConvexBearerForRequest(c));

    let page: {
      page: unknown[];
      isDone: boolean;
      continueCursor: string;
    };
    let scopeVerified = false;
    try {
      // The suite is read and project-matched FIRST so a valid suite id from
      // another of the caller's projects reads as NOT_FOUND here, rather than
      // relying on the backend's tenant-safe empty page — which is defense in
      // depth, not the answer: an empty page is indistinguishable from "this
      // suite has no analytics yet".
      const suite = await convex.query("testSuites:getTestSuite" as any, {
        suiteId,
      });
      requireProjectMatch(suite, projectId, "Eval suite");
      scopeVerified = true;
      page = await convex.query("testSuites:listEvalStageAnalytics" as any, {
        projectId,
        suiteId,
        // Omitted rather than sent as `undefined`: the Convex validators are
        // `v.optional`, and an explicit `undefined` is not the same as absent.
        ...(query.from !== undefined ? { from: query.from } : {}),
        ...(query.to !== undefined ? { to: query.to } : {}),
        ...(query.runGroupId !== undefined
          ? { runGroupId: query.runGroupId }
          : {}),
        paginationOpts: { numItems: limit, cursor },
      });
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          "Eval suite not found",
        );
      }
      // The backend's own inverted-window guard. Unreachable while the schema
      // above holds, and mapped anyway so the contract cannot drift into
      // answering a caller error with a 500.
      const data = (error as { data?: unknown } | null)?.data;
      if (
        data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        (data as { code?: unknown }).code === "INVALID_ARGUMENT"
      ) {
        const message = (data as { message?: unknown }).message;
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          typeof message === "string"
            ? message
            : "Invalid stage analytics window",
        );
      }
      throw translateConvexReadError(error, {
        ...scopedEvalReadOptions("Eval suite not found"),
        redactedIsRefusal: !scopeVerified,
      });
    }

    // Validated at the boundary with the REFINED schema — the structural one
    // would miss exactly the invariants a reader relies on (one overall slice,
    // the overall slice agreeing with the row's own trial count). A payload
    // that fails is an upstream fault: it is answered as a service error, never
    // as a 200 with the bad row quietly dropped, because a silently shortened
    // page is a denominator that changed without saying so.
    const rows: EvalStageAnalyticsV1[] = [];
    for (const row of page.page ?? []) {
      const parsed = evalStageAnalyticsSchema.safeParse(row);
      if (!parsed.success) {
        logger.warn(
          "[v1 evals] stage analytics row failed contract validation",
          {
            projectId,
            suiteId,
            // The ISSUE, never the row: the payload can carry intent labels and
            // host names, and a validation log is not the place for them.
            issue: parsed.error.issues[0]?.message ?? "unknown",
            path: parsed.error.issues[0]?.path?.join(".") ?? "",
          },
        );
        throw new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          "Stage analytics payload failed validation",
        );
      }
      rows.push(parsed.data as EvalStageAnalyticsV1);
    }

    return v1PageJson(c, rows, page.isDone ? undefined : page.continueCursor);
  },
);

// GET /v1/projects/:projectId/eval-runs/:runId/stage-analytics
//
// ONE run's materialized `EvalStageAnalyticsV1` document, addressed by run
// rather than reached by paging the suite.
//
// Not a convenience over the suite listing. That listing pages newest-first,
// so reaching a specific run through it costs work proportional to how long
// ago the run finished, and cannot answer at all once the run falls outside
// the pages walked. A run detail page already knows its run.
//
// A 404 covers BOTH "not visible to this caller" and "this run has no
// document", and the two are deliberately not distinguished: to a reader both
// mean UNMEASURED, and separating them would tell a caller that a run exists
// in a project they cannot see. The Convex reader fail-softs a visibility
// failure to `null` for the same reason.
//
// NOT backfilled: a run that terminalized before the materializer shipped has
// no row. That absence is the honest "unmeasured" answer and is never served
// as a funnel of zeros.
/**
 * ONE message for both 404 facts, because the route promises not to tell them
 * apart. `v1ErrorBody` returns this text to the caller, so distinct strings
 * would have handed anyone holding a run id the exact bit that answering both
 * with 404 was meant to hide.
 */
const RUN_ANALYTICS_NOT_FOUND = "Eval run stage analytics not found";

evals.get(
  "/projects/:projectId/eval-runs/:runId/stage-analytics",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = requireConvexIdParam(c, "runId", {
      scope: "v1.evals",
      notFoundMessage: RUN_ANALYTICS_NOT_FOUND,
    });
    const convex = createConvexClient(await getConvexBearerForRequest(c));

    let document: unknown;
    let runSuiteId: string | undefined;
    let scopeVerified = false;
    try {
      // The run is read and project-matched FIRST, exactly as the suite route
      // matches its suite: a valid run id from another of the caller's projects
      // must read as NOT_FOUND here rather than relying on the backend's
      // fail-soft null, which is defense in depth and not the answer.
      const run = await convex.query("testSuites:getTestSuiteRun" as any, {
        runId,
      });
      requireProjectMatch(run, projectId, "Eval run");
      scopeVerified = true;
      // Kept for the identity check below — the run we authorized is the only
      // thing that can say which suite this document is allowed to name.
      const suiteId = (run as { suiteId?: unknown } | null)?.suiteId;
      runSuiteId = typeof suiteId === "string" ? suiteId : undefined;
      document = await convex.query(
        "testSuites:getEvalRunStageAnalytics" as any,
        { runId },
      );
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          RUN_ANALYTICS_NOT_FOUND,
        );
      }
      throw translateConvexReadError(error, {
        ...scopedEvalReadOptions(RUN_ANALYTICS_NOT_FOUND),
        redactedIsRefusal: !scopeVerified,
      });
    }

    if (document === null || document === undefined) {
      // The SAME body as the not-visible 404 above, deliberately. The route's
      // whole non-enumeration promise is that "no document" and "not visible to
      // you" are indistinguishable — and `v1ErrorBody` returns the message to
      // the caller, so two different strings handed anyone holding a run id the
      // exact bit the matching status codes were hiding.
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        RUN_ANALYTICS_NOT_FOUND,
      );
    }

    // Validated with the REFINED schema, same as the listing: the structural one
    // would admit a document with two `overall` slices or an overall slice that
    // disagrees with the row's own trial count, and those are the invariants
    // every number a reader draws rests on. A payload that fails is an upstream
    // fault answered as a service error — never a 200 carrying the bad row.
    const parsed = evalStageAnalyticsSchema.safeParse(document);
    if (!parsed.success) {
      logger.warn("[v1 evals] run stage analytics failed contract validation", {
        projectId,
        runId,
        // The ISSUE, never the row: the payload carries intent labels and host
        // names, and a validation log is not the place for them.
        issue: parsed.error.issues[0]?.message ?? "unknown",
        path: parsed.error.issues[0]?.path?.join(".") ?? "",
      });
      throw new WebRouteError(
        502,
        ErrorCode.SERVER_UNREACHABLE,
        "Stage analytics payload failed validation",
      );
    }

    // Shape is not identity. `runId` and `suiteId` are only `string().min(1)` to
    // the schema, so a valid document for a DIFFERENT run parses perfectly and
    // would then be served under this run's heading.
    //
    // BOTH halves are checked. An earlier revision checked only `runId` and left
    // a comment saying the Convex reader cross-checks the suite — it does, but
    // that is the other side of the wire making its own guarantee, and this route
    // already holds the authorized run's `suiteId`. Asserting one half of an
    // identity and delegating the other is how the delegated half stops being
    // checked at all the day the reader is swapped, and `suiteId` is what the
    // client links on. `runSuiteId` is only compared when the run actually
    // carried one, so an older run shape cannot 502 a document that is fine.
    const identityMismatch =
      parsed.data.runId !== runId ||
      (runSuiteId !== undefined && parsed.data.suiteId !== runSuiteId);
    if (identityMismatch) {
      logger.warn("[v1 evals] run stage analytics identity does not match", {
        projectId,
        runId,
      });
      throw new WebRouteError(
        502,
        ErrorCode.SERVER_UNREACHABLE,
        "Stage analytics payload failed validation",
      );
    }

    return v1Resource(c, parsed.data as EvalStageAnalyticsV1);
  },
);

// GET /v1/projects/:projectId/eval-runs/:runId/gate
//
// ONE run's suite quality-gate report (`SuiteGateReportV1`), evaluated by
// the backend against the suite's stored policy. The project is bound in
// the path; the run is authorized FIRST so a valid id from another of the
// caller's projects reads as NOT_FOUND rather than leaking through the
// evaluator.
//
// A 404 is ONLY "this run is not visible". `not_configured` is a 200
// report, never a missing route. A deployment that predates the evaluator
// is FEATURE_NOT_SUPPORTED (422) — never a 404 that could be read as "no
// policy".
const RUN_GATE_NOT_FOUND = "Eval run not found";

evals.get("/projects/:projectId/eval-runs/:runId/gate", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = requireConvexIdParam(c, "runId", {
    scope: "v1.evals",
    notFoundMessage: RUN_GATE_NOT_FOUND,
  });
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let document: unknown;
  let scopeVerified = false;
  try {
    const run = await convex.query("testSuites:getTestSuiteRun" as any, {
      runId,
    });
    requireProjectMatch(run, projectId, "Eval run");
    scopeVerified = true;
    document = await convex.query("testSuites:evaluateSuiteGate" as any, {
      runId,
    });
  } catch (error) {
    if (isConvexFunctionMissing(error)) {
      throw convexFunctionUnavailableError(
        "This MCPJam deployment does not serve eval run quality-gate evaluation. That is a fact about the deployment, not about the run — do not report the run as having no policy.",
      );
    }
    if (isConvexNotVisibleError(error)) {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, RUN_GATE_NOT_FOUND);
    }
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions(RUN_GATE_NOT_FOUND),
      redactedIsRefusal: !scopeVerified,
    });
  }

  if (document === null || document === undefined) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Quality-gate evaluation returned no report",
    );
  }

  // B1b's query returns `{ report, receipt, evidence }`. The public route
  // projects `SuiteGateReportV1` unchanged — the receipt is the backend's
  // audit half and is not this contract.
  const payload =
    typeof document === "object" &&
    document !== null &&
    "report" in document &&
    (document as { report?: unknown }).report !== undefined
      ? (document as { report: unknown }).report
      : document;

  const parsed = suiteGateReportSchema.safeParse(payload);
  if (!parsed.success) {
    logger.warn(
      "[v1 evals] run quality-gate report failed contract validation",
      {
        projectId,
        runId,
        issue: parsed.error.issues[0]?.message ?? "unknown",
        path: parsed.error.issues[0]?.path?.join(".") ?? "",
      },
    );
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Quality-gate report failed validation",
    );
  }

  return v1Resource(c, parsed.data as SuiteGateReportV1);
});

// GET /v1/projects/:projectId/eval-runs/:runId/route-facts
//
// ONE run's materialized `EvalRunRouteFacts` document, addressed by run.
//
// A 404 covers BOTH "not visible to this caller" and "this run has no
// document", and the two are deliberately not distinguished: to a reader both
// mean UNMEASURED, and separating them would tell a caller that a run exists
// in a project they cannot see. The Convex reader fail-softs a visibility
// failure to `null` for the same reason.
//
// NOT backfilled: a run that terminalized before the materializer shipped has
// no row. That absence is the honest "unmeasured" answer and is never served
// as a document of zeros.
/**
 * ONE message for both 404 facts, because the route promises not to tell them
 * apart. `v1ErrorBody` returns this text to the caller, so distinct strings
 * would have handed anyone holding a run id the exact bit that answering both
 * with 404 was meant to hide.
 */
const RUN_ROUTE_FACTS_NOT_FOUND = "Eval run route facts not found";

evals.get("/projects/:projectId/eval-runs/:runId/route-facts", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = requireConvexIdParam(c, "runId", {
    scope: "v1.evals",
    notFoundMessage: RUN_ROUTE_FACTS_NOT_FOUND,
  });
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let document: unknown;
  let runSuiteId: string | undefined;
  let scopeVerified = false;
  try {
    // The run is read and project-matched FIRST, exactly as the suite route
    // matches its suite: a valid run id from another of the caller's projects
    // must read as NOT_FOUND here rather than relying on the backend's
    // fail-soft null, which is defense in depth and not the answer.
    const run = await convex.query("testSuites:getTestSuiteRun" as any, {
      runId,
    });
    requireProjectMatch(run, projectId, "Eval run");
    scopeVerified = true;
    // Kept for the identity check below — the run we authorized is the only
    // thing that can say which suite this document is allowed to name.
    const suiteId = (run as { suiteId?: unknown } | null)?.suiteId;
    runSuiteId = typeof suiteId === "string" ? suiteId : undefined;
    document = await convex.query("testSuites:getEvalRunRouteFacts" as any, {
      runId,
    });
  } catch (error) {
    if (isConvexNotVisibleError(error)) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        RUN_ROUTE_FACTS_NOT_FOUND,
      );
    }
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions(RUN_ROUTE_FACTS_NOT_FOUND),
      redactedIsRefusal: !scopeVerified,
    });
  }

  if (document === null || document === undefined) {
    // The SAME body as the not-visible 404 above, deliberately. The route's
    // whole non-enumeration promise is that "no document" and "not visible to
    // you" are indistinguishable — and `v1ErrorBody` returns the message to
    // the caller, so two different strings handed anyone holding a run id the
    // exact bit the matching status codes were hiding.
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      RUN_ROUTE_FACTS_NOT_FOUND,
    );
  }

  const parsed = evalRunRouteFactsSchema.safeParse(document);
  if (!parsed.success) {
    logger.warn("[v1 evals] run route facts failed contract validation", {
      projectId,
      runId,
      issue: parsed.error.issues[0]?.message ?? "unknown",
      path: parsed.error.issues[0]?.path?.join(".") ?? "",
    });
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Route facts payload failed validation",
    );
  }

  const identityMismatch =
    parsed.data.runId !== runId ||
    (runSuiteId !== undefined && parsed.data.suiteId !== runSuiteId);
  if (identityMismatch) {
    logger.warn("[v1 evals] run route facts identity does not match", {
      projectId,
      runId,
    });
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Route facts payload failed validation",
    );
  }

  return v1Resource(c, parsed.data as EvalRunRouteFacts);
});

// GET /v1/projects/:projectId/eval-runs/:runId/server-facts
//
// ONE run's SERVER FACTS: what the snapshot it ran against looked like, and
// what the setup phase observed. Computed on read (there is no table), so
// unlike route facts this never 404s for "no document" — a run with no
// snapshot answers `state: "unavailable"` with a reason, which is the honest
// difference between "we did not measure" and "there is nothing here".
//
// The 404 is therefore about VISIBILITY only, and its message says nothing a
// caller holding a run id could use to learn that the run exists somewhere
// else.
const RUN_SERVER_FACTS_NOT_FOUND = "Eval run server facts not found";

evals.get("/projects/:projectId/eval-runs/:runId/server-facts", async (c) => {
  const projectId = c.req.param("projectId");
  const runId = requireConvexIdParam(c, "runId", {
    scope: "v1.evals",
    notFoundMessage: RUN_SERVER_FACTS_NOT_FOUND,
  });
  const convex = createConvexClient(await getConvexBearerForRequest(c));

  let document: unknown;
  let runSuiteId: string | undefined;
  let scopeVerified = false;
  try {
    // Project-matched FIRST, same as route facts: a valid run id from another
    // of the caller's projects reads as NOT_FOUND here rather than relying on
    // the backend's fail-soft null, which is defense in depth and not the
    // answer.
    const run = await convex.query("testSuites:getTestSuiteRun" as any, {
      runId,
    });
    requireProjectMatch(run, projectId, "Eval run");
    scopeVerified = true;
    const suiteId = (run as { suiteId?: unknown } | null)?.suiteId;
    runSuiteId = typeof suiteId === "string" ? suiteId : undefined;
    document = await convex.query("testSuites:getEvalRunServerFacts" as any, {
      runId,
    });
  } catch (error) {
    // The backend deploys FIRST, but "first" is a window, not an instant: an
    // inspector rolled out during it reaches a deployment with no such
    // function. That is a fact about the deployment, and a generic 500 sends
    // the reader looking at their run for a cause that is not there.
    if (isConvexFunctionMissing(error)) {
      throw convexFunctionUnavailableError(
        "This MCPJam deployment does not serve eval run server facts. That is a fact about the deployment, not about the run — do not report the run as having no server to describe.",
      );
    }
    if (isConvexNotVisibleError(error)) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        RUN_SERVER_FACTS_NOT_FOUND,
      );
    }
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions(RUN_SERVER_FACTS_NOT_FOUND),
      redactedIsRefusal: !scopeVerified,
    });
  }

  if (document === null || document === undefined) {
    // A null is the backend's FAIL-SOFT AUTHORIZATION answer, not "no
    // document": `getEvalRunServerFacts` returns null when `authorizeForRun`
    // refuses, precisely so a caller cannot learn which run ids exist. An
    // authorized run always builds a document — a run with no snapshot
    // answers `state: "unavailable"` inside a valid one. So 404 is right
    // here, and it is still a statement about visibility only.
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      RUN_SERVER_FACTS_NOT_FOUND,
    );
  }

  const parsed = evalRunServerFactsSchema.safeParse(document);
  if (!parsed.success) {
    // A 502, not a silent pass-through. The backend builder is hand-mirrored
    // from this contract, so a parse failure means the two have drifted — and
    // serving a half-understood document would put numbers on a page whose
    // basis nobody can vouch for.
    logger.warn("[v1 evals] run server facts failed contract validation", {
      projectId,
      runId,
      issue: parsed.error.issues[0]?.message ?? "unknown",
      path: parsed.error.issues[0]?.path?.join(".") ?? "",
    });
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Server facts payload failed validation",
    );
  }

  const identityMismatch =
    parsed.data.runId !== runId ||
    (runSuiteId !== undefined && parsed.data.suiteId !== runSuiteId);
  if (identityMismatch) {
    logger.warn("[v1 evals] run server facts identity does not match", {
      projectId,
      runId,
    });
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "Server facts payload failed validation",
    );
  }

  return v1Resource(c, parsed.data as EvalRunServerFactsV1);
});

// ── Description experiments (PR-E3) ──────────────────────────────────
//
// Propose a rewritten tool description from a finished run, launch the
// two-arm replay (original + rewrite), and read the experiment document.
// The optional `report` is the published SDK contract; an invalid report
// is a 502, never a quietly-dropped field.

const DESCRIPTION_EXPERIMENT_NOT_FOUND =
  "Eval description experiment not found";

const proposeDescriptionRewriteSchema = z
  .object({
    toolName: z.string().min(1),
    caseIds: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

const startDescriptionExperimentSchema = z
  .object({
    caseScope: z.enum(["all", "affected"]).optional(),
    iterationOverride: z.number().int().min(1).max(10).optional(),
    maxTrials: z.number().int().min(1).max(400).optional(),
  })
  .strict();

function toDescriptionExperimentDto(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const id = String(raw.id ?? raw._id ?? "");
  const arms = raw.arms;
  const proposal = raw.proposal;
  const plan = raw.plan;
  return {
    id,
    suiteId: String(raw.suiteId ?? ""),
    sourceRunId: String(raw.sourceRunId ?? ""),
    toolName: String(raw.toolName ?? ""),
    ...(typeof raw.serverId === "string" ? { serverId: raw.serverId } : {}),
    ...(typeof raw.originalDescription === "string"
      ? { originalDescription: raw.originalDescription }
      : {}),
    ...(typeof raw.originalDescriptionHash === "string"
      ? { originalDescriptionHash: raw.originalDescriptionHash }
      : {}),
    ...(Array.isArray(raw.affectedCaseIds)
      ? { affectedCaseIds: raw.affectedCaseIds }
      : {}),
    ...(typeof raw.executionEngine === "string"
      ? { executionEngine: raw.executionEngine }
      : {}),
    status: raw.status,
    ...(typeof raw.errorCode === "string" ? { errorCode: raw.errorCode } : {}),
    ...(proposal && typeof proposal === "object" ? { proposal } : {}),
    ...(plan && typeof plan === "object" ? { plan } : {}),
    ...(typeof raw.runGroupId === "string"
      ? { runGroupId: raw.runGroupId }
      : {}),
    ...(arms && typeof arms === "object" ? { arms } : {}),
    ...(typeof raw.reportVersion === "number"
      ? { reportVersion: raw.reportVersion }
      : {}),
    ...(raw.report !== undefined ? { report: raw.report } : {}),
    ...(typeof raw.reportSourceMaxUpdatedAt === "number"
      ? { reportSourceMaxUpdatedAt: raw.reportSourceMaxUpdatedAt }
      : {}),
  };
}

function releaseRemainingGroupSlot(slot: RunGroupSlot): void {
  while (!slot.released) {
    releaseRunGroupSlotRef(slot);
  }
}

async function markDescriptionExperimentFailed(
  convexAuthToken: string,
  experimentId: string,
  errorCode: string,
  message: string,
): Promise<void> {
  try {
    const { convexClient } = createConvexClients(convexAuthToken);
    await convexClient.mutation("descriptionExperiments:markFailed" as any, {
      experimentId,
      errorCode,
      message,
    });
  } catch (error) {
    logger.warn("[v1 evals] failed to mark description experiment failed", {
      experimentId,
      errorCode,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

type DescriptionExperimentArmReadBack =
  | { state: "recorded"; experiment: Record<string, unknown> }
  | { state: "unrecorded" }
  | { state: "indeterminate"; error: string };

/** Read-back attempts after `recordArms` threw: the pause before each one. */
const ARM_READ_BACK_DELAYS_MS = [0, 150, 400];

/**
 * The experiment as it stands after `recordArms` threw. A Convex mutation
 * either committed or it did not, and from this side a lost response reads
 * exactly like a refusal — so before anything is cancelled the document is
 * read back, and a read that fails is retried: the blip that lost the
 * response is the likeliest reason a read would fail too.
 *
 * `recorded`: the arms name this request's own run ids, so the write
 * landed and the pair is a running experiment. `unrecorded`: a read
 * succeeded and the arms are not there — reads are consistent, so the
 * throw was a refusal and the caller cleans up. `indeterminate`: every
 * read failed, and the caller must not act on a guess — a running
 * experiment cancelled is the launch spent for nothing, while an
 * unrecorded pair left running is the caller's own planned trials,
 * bounded by the cap they accepted and cancellable with the experiment.
 */
async function readBackDescriptionExperimentArms(
  convexAuthToken: string,
  experimentId: string,
  arms: { original: string; rewrite: string },
): Promise<DescriptionExperimentArmReadBack> {
  let lastError: unknown;
  for (const delayMs of ARM_READ_BACK_DELAYS_MS) {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    try {
      const current = (await createConvexClient(convexAuthToken).query(
        "descriptionExperiments:getDescriptionExperiment" as any,
        { experimentId },
      )) as Record<string, unknown> | null;
      const recorded = current?.arms as
        { original?: unknown; rewrite?: unknown } | undefined;
      return current &&
        recorded?.original === arms.original &&
        recorded?.rewrite === arms.rewrite
        ? { state: "recorded", experiment: current }
        : { state: "unrecorded" };
    } catch (error) {
      lastError = error;
    }
  }
  const message =
    lastError instanceof Error ? lastError.message : String(lastError);
  logger.warn(
    "[v1 evals] could not read back a description experiment after recordArms failed",
    {
      experimentId,
      attempts: ARM_READ_BACK_DELAYS_MS.length,
      error: message,
    },
  );
  return { state: "indeterminate", error: message };
}

type SnapshotServerView = {
  serverId: string;
  /** Null when the entry carries no tool list at all — unreadable, not empty. */
  toolNames: string[] | null;
  captureFailed: boolean;
};

/** The server entries of an inline tool snapshot, read defensively. */
function readSnapshotServers(snapshot: unknown): SnapshotServerView[] {
  const servers =
    snapshot && typeof snapshot === "object"
      ? (snapshot as { servers?: unknown }).servers
      : undefined;
  if (!Array.isArray(servers)) return [];
  return servers.map((server, index) => {
    const entry = (server ?? {}) as {
      serverId?: unknown;
      tools?: unknown;
      captureError?: unknown;
    };
    return {
      serverId:
        typeof entry.serverId === "string" ? entry.serverId : `#${index}`,
      toolNames: Array.isArray(entry.tools)
        ? entry.tools.flatMap((tool) => {
            const name = (tool as { name?: unknown } | null)?.name;
            return typeof name === "string" ? [name] : [];
          })
        : null,
      captureFailed: typeof entry.captureError === "string",
    };
  });
}

/**
 * Why a description override for `toolName` cannot be attributed to ONE of
 * the run's tools, read off what the run document carries — or null when
 * nothing it carries says otherwise.
 *
 * The override applies by bare name: the runner hands every server the same
 * name-keyed override and then flattens their tools into one set, so a name
 * two servers share cannot say which tool the experiment changed, and a
 * report about it would be about neither. A server whose capture failed may
 * hold the same name unseen, so a partial catalog cannot say either.
 *
 * What a run document carries decides which of the two this route can see.
 * `toolSnapshotDebug.captureResult` is written for every run and names the
 * servers whose capture failed, so the partial-capture refusal holds for
 * every run. An inline `toolSnapshot` is present only on older rows — a new
 * row keeps the hash, and the catalog lives in the backend's archive — so
 * the shared-name refusal holds here only where the catalog is inline. The
 * backend makes both refusals over the archived catalog, at propose, at
 * launch and where the rewrite arm is created
 * (`descriptionOverrideAttributionRefusal`, MCPJam/mcpjam-backend#1254);
 * this is the copy at the door for what the document already says.
 */
function descriptionOverrideAttributionRefusal(
  run: unknown,
  toolName: string,
): {
  reason:
    | "DESCRIPTION_OVERRIDE_TOOL_AMBIGUOUS"
    | "DESCRIPTION_OVERRIDE_CATALOG_INCOMPLETE";
  message: string;
} | null {
  const doc = run as
    { toolSnapshot?: unknown; toolSnapshotDebug?: unknown } | null | undefined;
  const servers = readSnapshotServers(doc?.toolSnapshot);
  const offering = servers
    .filter((server) => server.toolNames?.includes(toolName))
    .map((server) => server.serverId);
  if (offering.length > 1) {
    return {
      reason: "DESCRIPTION_OVERRIDE_TOOL_AMBIGUOUS",
      message: `Tool "${toolName}" is served by ${
        offering.length
      } of this run's servers (${offering.join(
        ", ",
      )}). A description rewrite applies by tool name, so the experiment could not say which tool it changed.`,
    };
  }
  const failed = new Set<string>(
    servers
      .filter((server) => server.captureFailed || server.toolNames === null)
      .map((server) => server.serverId),
  );
  const captureResult = (
    doc?.toolSnapshotDebug as { captureResult?: unknown } | null | undefined
  )?.captureResult as
    { status?: unknown; failedServerIds?: unknown } | null | undefined;
  if (Array.isArray(captureResult?.failedServerIds)) {
    for (const id of captureResult.failedServerIds) {
      if (typeof id === "string") failed.add(id);
    }
  }
  if (failed.size > 0 || captureResult?.status === "partial") {
    const named = [...failed].sort();
    return {
      reason: "DESCRIPTION_OVERRIDE_CATALOG_INCOMPLETE",
      message: `This run's tool catalog was only partially captured${
        named.length > 0 ? ` (${named.join(", ")} failed)` : ""
      }, so the experiment cannot tell whether "${toolName}" is unique to one server.`,
    };
  }
  return null;
}

function throwIfDescriptionOverrideUnattributable(
  run: unknown,
  toolName: string,
): void {
  const refusal = descriptionOverrideAttributionRefusal(run, toolName);
  if (refusal) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, refusal.message, {
      reason: refusal.reason,
    });
  }
}

// GET /v1/projects/:projectId/eval-runs/:runId/description-experiments
// Collection for the source run. The Evaluate page keys one read on the
// run id; a missing list would make a reload look like no experiment
// exists until the operator proposes again.
evals.get(
  "/projects/:projectId/eval-runs/:runId/description-experiments",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const convex = createConvexClient(await getConvexBearerForRequest(c));

    let run: RunDoc | null;
    try {
      run = await convex.query("testSuites:getTestSuiteRun" as any, {
        runId,
      });
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
      }
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval run not found"),
      );
    }
    requireProjectMatch(run, projectId, "Eval run");

    let rows: unknown;
    try {
      rows = await convex.query(
        "descriptionExperiments:listDescriptionExperimentsForRun" as any,
        { sourceRunId: runId },
      );
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
      }
      throw translateConvexStatusError(error, EVAL_RUN_STATUS_READ) ?? error;
    }

    const items = (Array.isArray(rows) ? rows : []).map((row) => {
      const raw = (row ?? {}) as Record<string, unknown>;
      if (raw.report != null) {
        const parsed = descriptionExperimentReportSchema.safeParse(raw.report);
        if (!parsed.success) {
          logger.warn(
            "[v1 evals] description experiment report failed contract validation",
            {
              projectId,
              runId,
              experimentId: String(raw.id ?? raw._id ?? ""),
              issue: parsed.error.issues[0]?.message ?? "unknown",
              path: parsed.error.issues[0]?.path?.join(".") ?? "",
            },
          );
          throw new WebRouteError(
            502,
            ErrorCode.SERVER_UNREACHABLE,
            "Description experiment report failed validation",
          );
        }
        raw.report = parsed.data;
      }
      return toDescriptionExperimentDto(raw);
    });

    return v1Resource(c, { items });
  },
);

// POST /v1/projects/:projectId/eval-runs/:runId/description-experiments
evals.post(
  "/projects/:projectId/eval-runs/:runId/description-experiments",
  async (c) => {
    const projectId = c.req.param("projectId");
    const runId = evalIdParam(c, "runId", "Eval run");
    const body = parseWithSchema(
      proposeDescriptionRewriteSchema,
      await readJsonObjectBody(c),
    );
    const token = await getConvexBearerForRequest(c);
    const readClient = createConvexClient(token);

    let run: RunDoc | null;
    try {
      run = await readClient.query("testSuites:getTestSuiteRun" as any, {
        runId,
      });
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
      }
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval run not found"),
      );
    }
    requireProjectMatch(run, projectId, "Eval run");
    // Refused at the door, before the proposal spends: a name two servers
    // share, or a catalog with a failed capture, has no one tool for the
    // experiment to be about.
    throwIfDescriptionOverrideUnattributable(run, body.toolName);

    const { convexClient } = createConvexClients(token);
    let experiment: Record<string, unknown>;
    try {
      experiment = await convexClient.mutation(
        "descriptionExperiments:proposeDescriptionRewrite" as any,
        {
          sourceRunId: runId,
          toolName: body.toolName,
          ...(body.caseIds ? { caseIds: body.caseIds } : {}),
        },
      );
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
      }
      throw (
        translateConvexStatusError(error, EVAL_RUN_STATUS_READ) ??
        translateConvexError(error, {
          resource: "Eval description experiment",
        })
      );
    }

    return v1Resource(c, toDescriptionExperimentDto(experiment ?? {}), 202);
  },
);

// POST /v1/projects/:projectId/eval-description-experiments/:experimentId/start
evals.post(
  "/projects/:projectId/eval-description-experiments/:experimentId/start",
  async (c) => {
    const projectId = c.req.param("projectId");
    const experimentId = evalIdParam(
      c,
      "experimentId",
      "Eval description experiment",
    );
    const body = parseWithSchema(
      startDescriptionExperimentSchema,
      await readJsonObjectBody(c),
    );
    const token = await getConvexBearerForRequest(c);
    const readClient = createConvexClient(token);
    const { convexClient } = createConvexClients(token);

    let experiment: Record<string, unknown> | null;
    try {
      experiment = await readClient.query(
        "descriptionExperiments:getDescriptionExperiment" as any,
        { experimentId },
      );
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          DESCRIPTION_EXPERIMENT_NOT_FOUND,
        );
      }
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions(DESCRIPTION_EXPERIMENT_NOT_FOUND),
      );
    }
    if (!experiment) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        DESCRIPTION_EXPERIMENT_NOT_FOUND,
      );
    }
    requireProjectMatch(
      experiment as { projectId?: unknown },
      projectId,
      "Eval description experiment",
    );

    // Refuse a harness source here, before anything spends or moves state:
    // the backend's markLaunching holds the same rule, but the arms are
    // launched detached after a 202, so a refusal that only surfaced inside
    // the runner would leave two run rows and a stuck experiment.
    const sourceEngine = experiment.executionEngine;
    if (typeof sourceEngine === "string" && sourceEngine !== "emulated") {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Description rewrite experiments are only available for emulated runs.",
        { reason: "DESCRIPTION_OVERRIDE_ENGINE_UNSUPPORTED" },
      );
    }

    // The source run is read HERE, before the slot and before the experiment
    // leaves `proposed`: a run that is not visible, or a tool two of its
    // servers share (see propose), is a refusal at the door with nothing to
    // release or mark. The same document serves the launch below.
    let sourceRun: RunDoc | null;
    try {
      sourceRun = await readClient.query("testSuites:getTestSuiteRun" as any, {
        runId: String(experiment.sourceRunId),
      });
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval run not found");
      }
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval run not found"),
      );
    }
    requireProjectMatch(sourceRun, projectId, "Eval run");
    throwIfDescriptionOverrideUnattributable(
      sourceRun,
      String(experiment.toolName),
    );

    // The concurrency slot is taken BEFORE the experiment leaves `proposed`:
    // a rate-limited start is a retry, not a reason to make the developer
    // pay for a second proposal. One org slot for the pair — the two arms
    // are one intent, the same accounting a run group gets.
    const slotKey = orgConcurrencyKey(c);
    const slot = tryAcquireRunGroupSlot(slotKey, 2);
    if (!slot) {
      return v1Error(
        c,
        "RATE_LIMITED",
        `Too many concurrent eval runs (max ${MAX_CONCURRENT_RUNS}). Wait for an active run to finish.`,
        {
          reason: "CONCURRENT_RUN_LIMIT",
          maxConcurrentRuns: MAX_CONCURRENT_RUNS,
        },
      );
    }

    let launching: Record<string, unknown>;
    try {
      launching = await convexClient.mutation(
        "descriptionExperiments:markLaunching" as any,
        {
          experimentId,
          ...(body.caseScope !== undefined
            ? { caseScope: body.caseScope }
            : {}),
          ...(body.iterationOverride !== undefined
            ? { iterationOverride: body.iterationOverride }
            : {}),
          ...(body.maxTrials !== undefined
            ? { maxTrials: body.maxTrials }
            : {}),
        },
      );
    } catch (error) {
      // Nothing launched, so the slot goes back whole.
      slot.remaining = 1;
      releaseRunGroupSlotRef(slot);
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          DESCRIPTION_EXPERIMENT_NOT_FOUND,
        );
      }
      throw (
        translateConvexStatusError(error, {
          scope: "v1.evals",
          notFoundMessage: DESCRIPTION_EXPERIMENT_NOT_FOUND,
        }) ??
        translateConvexError(error, {
          resource: "Eval description experiment",
        })
      );
    }

    const sourceRunId = String(launching.sourceRunId ?? experiment.sourceRunId);
    const suiteId = String(launching.suiteId ?? experiment.suiteId);
    const plan = (launching.plan ?? experiment.plan) as
      { caseScope?: string; repetitions?: number } | undefined;
    const caseScope = body.caseScope ?? plan?.caseScope ?? "all";
    const affectedCaseIds = (launching.affectedCaseIds ??
      experiment.affectedCaseIds) as string[] | undefined;
    const caseIds =
      caseScope === "affected" && affectedCaseIds?.length
        ? affectedCaseIds
        : undefined;
    const iterationOverride = body.iterationOverride;

    const snapshot = (sourceRun as { configSnapshot?: Record<string, unknown> })
      ?.configSnapshot;
    const envRef = snapshot?.environmentRef as
      { environmentId?: string } | undefined;
    const namedHostId =
      (typeof (sourceRun as { namedHostId?: unknown }).namedHostId === "string"
        ? (sourceRun as { namedHostId: string }).namedHostId
        : undefined) ??
      (typeof snapshot?.namedHostId === "string"
        ? snapshot.namedHostId
        : undefined);

    let servers: Awaited<ReturnType<typeof resolveLaunchServers>>;
    try {
      servers = await resolveLaunchServers({
        convexAuthToken: token,
        projectId,
        suiteId,
        suiteReadPhase: "authorized",
        requestedEnvironmentId: envRef?.environmentId,
        namedHostId,
        requestedServerIds: [],
        requestedServerNames: undefined,
      });
    } catch (error) {
      releaseRemainingGroupSlot(slot);
      await markDescriptionExperimentFailed(
        token,
        experimentId,
        "LAUNCH_FAILED",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }

    const callerContext = callerContextFromHono(c);
    const xaaIssuer = resolveXaaIssuer(c, HOSTED_MODE);
    // Both arms of the experiment are one launch by one process; a badge that
    // differed between them would make the comparison look like two things.
    const launchContext = readLaunchContext(c);
    const armBodyBase = {
      suiteId,
      tests: [] as PublicInlineTest[],
      replayedFromRunId: sourceRunId,
      useCurrentSuiteConfig: false,
      runGroupId: experimentId,
      ...(caseIds ? { caseIds } : {}),
      ...(iterationOverride !== undefined ? { iterationOverride } : {}),
    };
    const accountSource = sourceRun?.accountsAtRun?.some((entry: { cases?: unknown[] }) => entry.cases?.length)
      ? { runId: sourceRunId }
      : undefined;

    let original: LaunchedEvalRun | undefined;
    try {
      original = await launchEvalRun({
        callerContext,
        xaaIssuer,
        projectId,
        convexAuthToken: token,
        vocabulary: vocabularyOf(c),
        launchContext,
        body: {
          ...armBodyBase,
          idempotencyKey: `${experimentId}:original`,
        },
        suiteRerun: true,
        accountSource,
        environmentId: servers.environmentId,
        environmentLaunch: servers.environmentLaunch,
        serverIds: servers.serverIds,
        serverNames: servers.serverNames,
        onSettled: () => releaseRunGroupSlotRef(slot),
      });
    } catch (error) {
      releaseRemainingGroupSlot(slot);
      await markDescriptionExperimentFailed(
        token,
        experimentId,
        "LAUNCH_FAILED",
        error instanceof Error ? error.message : String(error),
      );
      throw translateImportIneligibleError(error) ?? error;
    }

    let rewrite: LaunchedEvalRun;
    try {
      rewrite = await launchEvalRun({
        callerContext,
        xaaIssuer,
        projectId,
        convexAuthToken: token,
        vocabulary: vocabularyOf(c),
        launchContext,
        body: {
          ...armBodyBase,
          idempotencyKey: `${experimentId}:rewrite`,
          toolDescriptionOverride: { experimentId },
        },
        suiteRerun: true,
        accountSource,
        environmentId: servers.environmentId,
        environmentLaunch: servers.environmentLaunch,
        serverIds: servers.serverIds,
        serverNames: servers.serverNames,
        onSettled: () => releaseRunGroupSlotRef(slot),
      });
    } catch (error) {
      releaseRunGroupSlotRef(slot);
      try {
        await convexClient.mutation("testSuites:cancelTestSuiteRun" as any, {
          runId: original.runId,
        });
      } catch (cancelError) {
        logger.warn(
          "[v1 evals] failed to cancel original description-experiment arm",
          {
            experimentId,
            runId: original.runId,
            error:
              cancelError instanceof Error
                ? cancelError.message
                : String(cancelError),
          },
        );
      }
      await markDescriptionExperimentFailed(
        token,
        experimentId,
        "LAUNCH_FAILED",
        error instanceof Error ? error.message : String(error),
      );
      throw translateImportIneligibleError(error) ?? error;
    }

    let recorded: Record<string, unknown>;
    try {
      recorded = await convexClient.mutation(
        "descriptionExperiments:recordArms" as any,
        {
          experimentId,
          originalRunId: original.runId,
          rewriteRunId: rewrite.runId,
        },
      );
    } catch (error) {
      logger.warn("[v1 evals] failed to record description-experiment arms", {
        experimentId,
        originalRunId: original.runId,
        rewriteRunId: rewrite.runId,
        error: error instanceof Error ? error.message : String(error),
      });
      // A lost response reads like a refusal from here, and the two call for
      // opposite handling: if the write landed, the pair is a running
      // experiment and nothing below may touch it.
      const readBack = await readBackDescriptionExperimentArms(
        token,
        experimentId,
        { original: original.runId, rewrite: rewrite.runId },
      );
      if (readBack.state === "recorded") {
        return v1Resource(
          c,
          toDescriptionExperimentDto(readBack.experiment),
          202,
        );
      }
      if (readBack.state === "indeterminate") {
        // Nothing destructive on an unknown state. If the write landed, the
        // pair is a running experiment and the next read says so. If it did
        // not, the experiment is still `launching` with two arms it never
        // recorded, and only the run cancel route can stop them — an
        // experiment cancel cannot reach arms it does not know about, and
        // this surface offers none. So the response names both runs. (The
        // durable fix is the backend's: link each arm to its experiment in
        // the mutation that creates the arm, so there is no window in which
        // a launched arm is unrecorded.)
        throw new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          "Both arms launched, but whether they were recorded on the experiment could not be confirmed. Read the experiment back: `running` means they were recorded and nothing more is needed; `launching` means they were not — stop the two runs named in `details` with the eval-run cancel route (POST /projects/:projectId/eval-runs/:runId/cancel), since cancelling the experiment cannot reach arms it never recorded.",
          {
            reason: "ARMS_RECORD_UNCONFIRMED",
            experimentId,
            originalRunId: original.runId,
            rewriteRunId: rewrite.runId,
            readBackError: readBack.error,
          },
        );
      }
      // Both arms are already running detached. Without the arm ids the
      // experiment can never reach a report, so it does not stay `launching`:
      // the arms are stopped and the experiment marked, each best-effort so
      // one refusal cannot mask the other.
      for (const armRunId of [original.runId, rewrite.runId]) {
        try {
          await convexClient.mutation("testSuites:cancelTestSuiteRun" as any, {
            runId: armRunId,
          });
        } catch (cancelError) {
          logger.warn("[v1 evals] failed to cancel an unrecorded arm", {
            experimentId,
            runId: armRunId,
            error:
              cancelError instanceof Error
                ? cancelError.message
                : String(cancelError),
          });
        }
      }
      await markDescriptionExperimentFailed(
        token,
        experimentId,
        "ARMS_NOT_RECORDED",
        error instanceof Error ? error.message : String(error),
      );
      throw translateConvexError(error, {
        resource: "Eval description experiment",
      });
    }

    return v1Resource(
      c,
      toDescriptionExperimentDto(recorded ?? launching),
      202,
    );
  },
);

// GET /v1/projects/:projectId/eval-description-experiments/:experimentId
evals.get(
  "/projects/:projectId/eval-description-experiments/:experimentId",
  async (c) => {
    const projectId = c.req.param("projectId");
    const experimentId = evalIdParam(
      c,
      "experimentId",
      "Eval description experiment",
    );
    const convex = createConvexClient(await getConvexBearerForRequest(c));

    let document: unknown;
    try {
      document = await convex.query(
        "descriptionExperiments:getDescriptionExperiment" as any,
        { experimentId },
      );
    } catch (error) {
      if (isConvexNotVisibleError(error)) {
        throw new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          DESCRIPTION_EXPERIMENT_NOT_FOUND,
        );
      }
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions(DESCRIPTION_EXPERIMENT_NOT_FOUND),
      );
    }

    if (document === null || document === undefined) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        DESCRIPTION_EXPERIMENT_NOT_FOUND,
      );
    }

    const raw = document as Record<string, unknown>;
    requireProjectMatch(
      raw as { projectId?: unknown },
      projectId,
      "Eval description experiment",
    );

    if (raw.id !== undefined && String(raw.id) !== experimentId) {
      const storedId = String(raw.id ?? raw._id ?? "");
      if (storedId && storedId !== experimentId) {
        logger.warn(
          "[v1 evals] description experiment identity does not match",
          {
            projectId,
            experimentId,
          },
        );
        throw new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          "Description experiment payload failed validation",
        );
      }
    }

    if (raw.report != null) {
      const parsed = descriptionExperimentReportSchema.safeParse(raw.report);
      if (!parsed.success) {
        logger.warn(
          "[v1 evals] description experiment report failed contract validation",
          {
            projectId,
            experimentId,
            issue: parsed.error.issues[0]?.message ?? "unknown",
            path: parsed.error.issues[0]?.path?.join(".") ?? "",
          },
        );
        throw new WebRouteError(
          502,
          ErrorCode.SERVER_UNREACHABLE,
          "Description experiment report failed validation",
        );
      }
      raw.report = parsed.data;
    }

    return v1Resource(c, toDescriptionExperimentDto(raw));
  },
);

// ── Eval suite/case editing routes ───────────────────────────────────

/** Read a suite (project-scoped) + its execution config for the detail DTO. */
async function readSuiteDetail(
  convexAuthToken: string,
  projectId: string,
  suiteId: string,
  // REQUIRED, deliberately: a default of 1 here is a silent fallback, and it
  // already cost us one endpoint that answered a vocabulary-2 request with the
  // legacy spelling. Making the compiler ask means a new reader cannot forget.
  vocabulary: EvalVocabulary,
  phase: EvalReadPhase,
) {
  const convex = createConvexClient(convexAuthToken);
  let suite: SuiteDoc | null;
  try {
    suite = await convex.query("testSuites:getTestSuite" as any, { suiteId });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found", phase),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  let execConfig: any = null;
  try {
    execConfig = await convex.query("hostConfigsV2:getSuiteConfig" as any, {
      suiteId,
    });
  } catch {
    execConfig = null;
  }
  // The suite row stores the computer-image PIN as an id only. Resolve the
  // name beside it so a caller can echo back what it set — that is what the
  // picker shows and what a person recognizes. Best-effort: a failed lookup
  // (a deleted image, a caller who can read the suite but not the image list)
  // reports the id with a null name rather than failing the whole read.
  let computerEnvironmentName: string | null = null;
  const pinnedImageId = suite!.environment?.computerEnvironmentId;
  if (pinnedImageId) {
    try {
      const image: any = await convex.query(
        "computerEnvironments:getEnvironment" as any,
        { environmentId: String(pinnedImageId) },
      );
      if (typeof image?.name === "string") computerEnvironmentName = image.name;
    } catch {
      computerEnvironmentName = null;
    }
  }
  return toSuiteDetailDto(
    suite!,
    execConfig,
    { computerEnvironmentName },
    vocabulary,
  );
}

/** Default execution models for a new case: the suite's configured model. */
async function defaultCaseModels(
  convex: ReturnType<typeof createConvexClient>,
  suiteId: string,
): Promise<Array<{ model: string; provider: string }>> {
  try {
    const cfg: any = await convex.query("hostConfigsV2:getSuiteConfig" as any, {
      suiteId,
    });
    // Trim BEFORE the emptiness test, not after: a whitespace-only config id is
    // no id. It cannot currently reach the return (`providerForModelId` also
    // rejects blanks, so the provider lookup fails first and this falls through
    // to "no default"), but that makes the guard here correct only by way of
    // another function's behaviour. Testing the value actually returned keeps it
    // true locally.
    const modelId =
      typeof cfg?.modelId === "string" ? (cfg.modelId as string).trim() : "";
    if (modelId) {
      // Suite configs store bare ids (e.g. "claude-sonnet-4-5"); resolve the
      // provider via the catalog so the new case isn't persisted model-less.
      //
      // ATTRIBUTED, not total: pinning a case to a provider is a durable write,
      // and the classifier's `ollama` catch-all is a guess. A suite default we
      // cannot place (an org BYOK id, a catalog-only id) falls through to "no
      // default", which is not a failure — it is the case inheriting the suite
      // model at run time, where the runner can see keys this route cannot.
      const provider = attributedProvider(modelId);
      if (provider) {
        return [{ model: modelId, provider }];
      }
    }
  } catch {
    // No resolvable suite model — the case inherits the suite default at run.
  }
  return [];
}

/**
 * Resolve project-server selectors (names OR IDs) to Convex server IDs against
 * the project's server catalog — no live connection. Used by generate so the
 * public `servers` override accepts names even on direct API calls (batch
 * authorization only accepts IDs).
 */
async function resolveProjectServerSelectors(
  convex: ReturnType<typeof createConvexClient>,
  projectId: string,
  selectors: string[],
): Promise<{ serverIds: string[]; serverNames: string[] }> {
  let servers: any[];
  try {
    servers = await convex.query("servers:getProjectServers" as any, {
      projectId,
    });
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  const byId = new Map<string, any>();
  const byName = new Map<string, any[]>();
  for (const s of servers ?? []) {
    byId.set(String(s._id), s);
    const key = String(s.name ?? "").toLocaleLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), s]);
  }
  const serverIds: string[] = [];
  const serverNames: string[] = [];
  for (const selector of selectors) {
    const trimmed = selector.trim();
    let match = byId.get(trimmed);
    if (!match) {
      const named = byName.get(trimmed.toLocaleLowerCase()) ?? [];
      if (named.length > 1) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          `Server name "${trimmed}" is ambiguous; use the server id.`,
        );
      }
      match = named[0];
    }
    if (!match) {
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        `Server "${trimmed}" not found in this project.`,
      );
    }
    serverIds.push(String(match._id));
    serverNames.push(String(match.name ?? ""));
  }
  return { serverIds, serverNames };
}

// GET /v1/projects/:projectId/eval-suites/:suiteId — full suite settings.
evals.get("/projects/:projectId/eval-suites/:suiteId", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const token = await getConvexBearerForRequest(c);
  return suiteResource(
    c,
    await readSuiteDetail(
      token,
      projectId,
      suiteId,
      vocabularyOf(c),
      "preflight",
    ),
  );
});

/**
 * Map the public per-case grading fields onto `updateTestSuite` arguments.
 *
 * TWO CASES, and conflating them is how a caller loses a field they never
 * mentioned. `verdictPolicyDefaults` is stored and written WHOLESALE, so:
 *
 *   - a suite on the SUITE-WIDE threshold has nothing to merge over. Sending
 *     `repetitions` alone would materialize a per-case criterion with no
 *     threshold, which the backend refuses
 *     (`assertValidV2SuiteDefaults`) — so this route refuses first, with a
 *     message that names the missing half instead of a platform error that
 *     names neither. Changing which criterion decides the suite is therefore
 *     explicit: both fields, or no change.
 *   - a suite already on PER-CASE grading merges field-by-field over what is
 *     stored, including inside `validity`, because PATCH is merge semantics
 *     everywhere else on this body and a caller adjusting one ceiling did not
 *     ask to clear the others.
 *
 * `minimumAccuracy` on a per-case suite is refused rather than translated, and
 * the message says why: the two thresholds differ in SCOPE as well as units,
 * so dividing the percent by 100 moves the bar for every suite with more than
 * one case. Silently answering a question the caller did not ask is worse than
 * refusing the one they did.
 */
function applyVerdictPolicySettings(
  suite: SuiteDoc,
  settings: NonNullable<z.infer<typeof updateSuiteSchema>["settings"]>,
  updateArgs: Record<string, unknown>,
  names: CountFieldNames = countFieldNames(1),
): void {
  const isV2 = isEvalVerdictPolicyV2(suite.verdictPolicyVersion);
  if (settings.minimumAccuracy !== undefined && isV2) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "This suite is decided by per-case grading: each case must pass at least settings.passThreshold (a FRACTION) of its own iterations. settings.minimumAccuracy is a suite-wide PERCENT over the whole run, which is a different criterion and not a unit conversion of this one — ten cases, nine always passing and one always failing, passes a 90% suite-wide bar and fails a 0.9 per-case one. Send settings.passThreshold.",
    );
  }
  const touchesPolicy =
    settings.repetitions !== undefined ||
    settings.passThreshold !== undefined ||
    settings.validity !== undefined;
  if (!touchesPolicy) return;

  if (!isV2) {
    if (
      settings.repetitions === undefined ||
      settings.passThreshold === undefined
    ) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        `This suite is decided by a suite-wide accuracy threshold, so switching it to per-case grading requires both ${names.settingsExactCount} and settings.passThreshold: a per-case criterion is a fraction over a case's own iterations, and neither half answers what a case is graded against on its own. Sending both is what makes the change explicit — it re-decides every case in the suite, so it is never a side effect of editing one field.`,
      );
    }
    updateArgs.verdictPolicyVersion = EVAL_VERDICT_POLICY_VERSION;
    updateArgs.verdictPolicyDefaults = {
      repetitions: settings.repetitions,
      passThreshold: settings.passThreshold,
      ...(settings.validity ? { validity: settings.validity } : {}),
    };
    return;
  }

  const stored = (suite.verdictPolicyDefaults ?? {}) as {
    repetitions?: number;
    passThreshold?: number;
    validity?: Record<string, number>;
  };
  const validity = {
    ...(stored.validity ?? {}),
    ...(settings.validity ?? {}),
  };
  updateArgs.verdictPolicyDefaults = {
    ...stored,
    ...(settings.repetitions !== undefined
      ? { repetitions: settings.repetitions }
      : {}),
    ...(settings.passThreshold !== undefined
      ? { passThreshold: settings.passThreshold }
      : {}),
    ...(Object.keys(validity).length > 0 ? { validity } : {}),
  };
}

// PATCH /v1/projects/:projectId/eval-suites/:suiteId — edit suite settings.
evals.patch("/projects/:projectId/eval-suites/:suiteId", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const vocabulary = vocabularyOf(c);
  const body = parseUpdateSuiteBody(c, await readJsonObjectBody(c));
  const token = await getConvexBearerForRequest(c);
  const { convexClient } = createConvexClients(token);

  // Read first: project-scope guard + source for host/server-subset resolution.
  const readClient = createConvexClient(token);
  let suite: SuiteDoc | null;
  try {
    suite = await readClient.query("testSuites:getTestSuite" as any, {
      suiteId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found"),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  const declaredSuiteId = declaredSuiteIdOf(c, body);
  assertSuiteWritableViaApi(suite!, { declaredSuiteId });

  // Precheck the one environment rejection a caller is likely to hit, before
  // any of the edits below commit — this handler applies several mutations in
  // sequence, so a late failure would otherwise 400 with the earlier edits
  // already persisted.
  if (body.environmentIds !== undefined) {
    assertScheduleSurvivesEnvironmentChange(suite!, body.environmentIds ?? []);
  }

  // An environment suite's servers are its environments' group, never a
  // per-client pick. Refuse before the first write, so a PATCH never saves
  // half of itself and then fails on the host list.
  if (
    (suite!.environmentIds?.length ?? 0) > 0 &&
    body.hosts?.some((entry) => entry.servers !== undefined)
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "An environment suite's servers come from its environments' server group, not per client. Send `environment.servers` instead of `hosts[].servers`.",
    );
  }

  const updateArgs: Record<string, unknown> = { suiteId };
  if (body.accounts !== undefined) updateArgs.accounts = accountSelectionsForStorage(body.accounts);
  if (body.name !== undefined) updateArgs.name = body.name;
  if (body.description !== undefined) updateArgs.description = body.description;
  // An ENVIRONMENT suite's servers and image are its environments'. On a
  // backend that carries settings onto them, send what the caller asked for
  // as `environmentSettings` (servers become the environments' group, the
  // image every environment's pin, `null` clearing it) rather than the
  // legacy envelope, which is compared with the suite row's own stale pin.
  const environmentSuite =
    body.environment !== undefined &&
    (suite!.environmentIds?.length ?? 0) > 0 &&
    (await readClient
      .query("projectEnvironments:getCapabilities" as any, { projectId })
      .then(
        (caps: { environmentSuiteSettings?: boolean } | null) =>
          caps?.environmentSuiteSettings === true,
      )
      .catch(() => false));
  if (body.environment !== undefined && environmentSuite) {
    const environmentSettings: Record<string, unknown> = {};
    if (body.environment.servers !== undefined) {
      environmentSettings.servers = body.environment.servers;
    }
    if (body.environment.computerEnvironment !== undefined) {
      environmentSettings.computerEnvironmentId =
        body.environment.computerEnvironment === null
          ? null
          : (
              await resolveComputerEnvironment(
                readClient,
                projectId,
                body.environment.computerEnvironment,
              )
            ).id;
    }
    if (Object.keys(environmentSettings).length > 0) {
      updateArgs.environmentSettings = environmentSettings;
    }
  } else if (body.environment !== undefined) {
    logLegacyEvalRequest({
      surface: "suite_patch",
      use:
        (suite!.environmentIds?.length ?? 0) > 0
          ? "environment_envelope_on_environment_suite"
          : "environment_envelope",
      suiteId,
      projectId,
    });
    // `updateTestSuite` REPLACES the environment envelope wholesale, so this
    // has to be a merge over the suite's current one. Sending `{ servers }`
    // alone — which is what this did — silently dropped the server bindings
    // and the computer-image pin on any edit that touched servers. The suite
    // settings sheet spreads the current environment for exactly this reason.
    const current = suite!.environment ?? {};
    const environment: Record<string, unknown> = {
      servers: body.environment.servers ?? current.servers ?? [],
      ...(current.serverBindings
        ? { serverBindings: current.serverBindings }
        : {}),
    };
    if (body.environment.computerEnvironment === undefined) {
      // Untouched: carry the existing pin through the rebuild.
      if (current.computerEnvironmentId) {
        environment.computerEnvironmentId = current.computerEnvironmentId;
      }
    } else if (body.environment.computerEnvironment !== null) {
      // Resolved BEFORE the write so an unknown image is a clean 404 rather
      // than a rejected mutation with the rest of the PATCH already applied.
      const image = await resolveComputerEnvironment(
        readClient,
        projectId,
        body.environment.computerEnvironment,
      );
      environment.computerEnvironmentId = image.id;
    }
    // `null` falls through with the key absent, which is how the platform
    // spells "no pin" — the environment validator has no null for it.
    updateArgs.environment = environment;
    // Only a server-list change needs the host config refreshed; a pin edit
    // does not touch which servers a host sees.
    if (body.environment.servers !== undefined) {
      updateArgs.refreshHostConfigFromEnvironment = true;
    }
  }
  if (body.settings) {
    const s = body.settings;
    if (s.minimumAccuracy !== undefined)
      updateArgs.defaultPassCriteria = { minimumPassRate: s.minimumAccuracy };
    // Forwarded verbatim, `null` INCLUDED: the platform reads null as "clear"
    // and `undefined` as "leave alone", so collapsing null to undefined here
    // would turn every attempt to remove the floor into a silent no-op.
    if (s.minimumIterations !== undefined)
      updateArgs.minIterations = s.minimumIterations;
    // Forwarded verbatim, `null` INCLUDED, for the same reason as the floor
    // above: the platform reads null as "clear back to the defaults". Sending
    // nothing when the schema accepted a value is the failure this program has
    // already shipped once — a field parsed, 200 returned, and the setting
    // silently dropped, with green CI throughout because the settings ratchet
    // proves the schema PARSES the path, not that the handler acts on it.
    if (s.executionBudgets !== undefined)
      updateArgs.executionBudgets = s.executionBudgets;
    // PATCH is merge semantics: updateTestSuite replaces these objects
    // wholesale, so a partial public field (e.g. only matchOptions.arguments,
    // or only judge.model) must be layered onto the suite's CURRENT values —
    // otherwise unmentioned fields (toolCallOrder, judge.enabled, threshold…)
    // are dropped and silently reset on read.
    if (s.matchOptions !== undefined)
      updateArgs.defaultMatchOptions =
        s.matchOptions === null
          ? null
          : mergeMatchOptions(suite!.defaultMatchOptions, s.matchOptions);
    if (s.checks !== undefined)
      updateArgs.defaultPredicates =
        s.checks === null
          ? null
          : normalizeCheckRolesForVocabulary(
              s.checks,
              vocabulary,
              "settings.checks",
            );
    if (s.judge !== undefined) {
      const goalCompletion: Record<string, unknown> = {
        ...(suite!.judgeConfig?.goalCompletion ?? {}),
      };
      if (s.judge.enabled !== undefined)
        goalCompletion.enabled = s.judge.enabled;
      if (s.judge.model !== undefined) {
        goalCompletion.judgeModel = s.judge.model;
        // The stored judge selection belongs to ONE model. A bare model change
        // used to carry it along — a selection (and its effort and payer) for
        // a model the judge no longer runs. Kept only while it still matches;
        // dropped otherwise, with its conversion marker, so the platform
        // converts the new bare id. The saved effort goes with it: effort is
        // resolved per model, so the new model starts with none.
        const keptJudgeSelection = requestedSelectionIfMatches(
          goalCompletion.judgeSelection as RequestedModelSelection | undefined,
          s.judge.model ?? undefined,
        );
        if (!keptJudgeSelection) {
          delete goalCompletion.judgeSelection;
          delete goalCompletion.judgeSelectionOrigin;
        }
      }
      if (s.judge.autoRun !== undefined)
        goalCompletion.autoRun = s.judge.autoRun;
      if (s.judge.threshold !== undefined)
        goalCompletion.threshold = s.judge.threshold;
      // Now actually forwarded. See the schema above: this key was accepted
      // by the SDK's request type and dropped here, so a judge role authored
      // over the API never reached the platform that enforces it.
      if (s.judge.role !== undefined)
        goalCompletion.role = normalizeJudgeRoleForVocabulary(
          { role: s.judge.role },
          vocabulary,
          "settings.judge",
        ).role;
      if (s.judge.severity !== undefined)
        goalCompletion.severity = s.judge.severity;
      // A legacy Warn judge stored `severity: "warn"`, which is legal ONLY
      // beside an advisory role. This merge starts from the stored slot, so
      // without this a PATCH that only raises the role to Required would carry
      // that severity along and be refused at the platform boundary — leaving
      // the new Required control unable to save for exactly the suites the
      // rename exists to move off Warn. An INHERITED severity is dropped; one
      // the caller sent in this same request is left to be refused, because a
      // request that explicitly asks for both is a caller error and silence
      // would hide it.
      if (
        s.judge.severity === undefined &&
        isRequiredRole(goalCompletion.role)
      ) {
        delete goalCompletion.severity;
      }
      // The RUBRIC is a suite field, not a judge-config one — it is stored
      // beside `judgeConfig` because it is hashed into every verdict and
      // editing it retires the suite's calibration. Nested under `judge` on
      // the wire because that is where a caller looks for it.
      if (s.judge.rubric !== undefined) updateArgs.judgeRubric = s.judge.rubric;
      // Preserve every stored slot this route cannot write. A
      // goal-completion-only write must not drop a reserved slot, because
      // `updateTestSuite` replaces `judgeConfig` wholesale; a write to one of
      // them is refused by the schema before this merge runs.
      const preserved = Object.fromEntries(
        PUBLIC_UNWRITABLE_JUDGE_SLOTS.filter(
          (slot) => suite!.judgeConfig?.[slot],
        ).map((slot) => [slot, suite!.judgeConfig[slot]]),
      );
      updateArgs.judgeConfig = { goalCompletion, ...preserved };
    }
    applyVerdictPolicySettings(
      suite!,
      s,
      updateArgs,
      countFieldNames(vocabularyOf(c)),
    );
    for (const key of ["codeEvaluators", "scripts", "grading"] as const) {
      if (s[key] !== undefined) updateArgs[key] = s[key];
    }
  }

  // ONE revision group for the whole request.
  //
  // This handler applies up to four mutations, and each one records its own
  // suite revision. Without a shared group id, a single PATCH that edits the
  // name and the environments reads in the history as two unrelated edits by
  // the same person a millisecond apart — which is the thing the revision log
  // exists to stop being ambiguous.
  const revisionGroupId = randomUUID();
  const revision = { source: "api" as const, groupId: revisionGroupId };

  // The precondition rides on the FIRST write only. Re-sending it on the
  // later mutations would compare against a number this request has itself
  // just advanced, refusing the caller's own edit. `takePrecondition` hands
  // it out once, to whichever `updateTestSuite` call runs first.
  let preconditionCarried = body.expectedRevisionNumber === undefined;
  const takePrecondition = (): { expectedRevisionNumber?: number } => {
    if (preconditionCarried) return {};
    preconditionCarried = true;
    return { expectedRevisionNumber: body.expectedRevisionNumber };
  };

  // Quality-gate writes go through applySuiteSettings FIRST, before any
  // other PATCH field, so a predictable authorization/reason refusal
  // cannot leave the rest of the body already applied. The protected core
  // is the only writer for this field.
  if (body.settings?.qualityGate !== undefined) {
    try {
      await convexClient.mutation("testSuites:applySuiteSettings" as any, {
        suiteId,
        gatePolicy: body.settings.qualityGate,
        revision: {
          ...revision,
          note: body.revisionNote,
        },
        ...fileSyncArg(declaredSuiteId),
        ...takePrecondition(),
      });
    } catch (error) {
      throw translateConvexWriteError(error, "quality-gate settings writes");
    }
  }

  // Only call updateTestSuite when there's something beyond the suiteId.
  if (Object.keys(updateArgs).length > 1) {
    try {
      await convexClient.mutation("testSuites:updateTestSuite" as any, {
        ...updateArgs,
        revision,
        ...fileSyncArg(declaredSuiteId),
        ...takePrecondition(),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }
  }

  // Host attachments resolve their per-host server picks against the suite's
  // environment bindings — so apply them AFTER the environment update above and
  // re-read, letting one PATCH atomically add a server (environment.servers)
  // and scope a host to that newly-added server.
  if (body.hosts !== undefined) {
    const refreshed: SuiteDoc | null =
      updateArgs.environment || updateArgs.environmentSettings
        ? await readClient.query("testSuites:getTestSuite" as any, { suiteId })
        : suite;
    try {
      await convexClient.mutation("testSuites:updateTestSuite" as any, {
        suiteId,
        hostAttachments: await resolveHostAttachments(
          convexClient,
          projectId,
          refreshed ?? suite!,
          body.hosts,
        ),
        revision,
        ...fileSyncArg(declaredSuiteId),
        ...takePrecondition(),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }
  }

  // A body with no settings field and no hosts never called `updateTestSuite`,
  // which is the only mutation that accepts the precondition. Without this
  // check, `{ environmentIds, expectedRevisionNumber: 3 }` against a suite at
  // revision 5 wrote unconditionally and answered 200 — the one thing the
  // field promises not to do. Compared here, against the row the request
  // already read, BEFORE the writes below; the same rule the backend applies
  // (absent revision reads as 0).
  if (!preconditionCarried) {
    const currentRevisionNumber =
      (suite as { revisionNumber?: number } | null)?.revisionNumber ?? 0;
    if (currentRevisionNumber !== body.expectedRevisionNumber) {
      throw new WebRouteError(
        409,
        ErrorCode.CONFLICT,
        `This suite changed since you loaded it (current revision ${currentRevisionNumber}).`,
        { currentRevisionNumber },
      );
    }
    preconditionCarried = true;
  }

  // Execution config edits go through setSuiteConfig (preserves servers).
  if (body.executionConfig) {
    let current: any = null;
    try {
      current = await readClient.query("hostConfigsV2:getSuiteConfig" as any, {
        suiteId,
      });
    } catch {
      current = null;
    }
    if (!current) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "Suite has no execution config to edit yet.",
      );
    }
    const input = hostConfigDtoToInput(current);
    // A store-once config may carry only its selection; the read computes
    // `modelId` from it, and so does this.
    if (typeof input.modelId !== "string" || !input.modelId) {
      const fromSelection = computedModelId(input.modelSelection, undefined);
      if (fromSelection) input.modelId = fromSelection;
    }
    if (body.executionConfig.model !== undefined)
      input.modelId = body.executionConfig.model;
    // The stored selection belongs to ONE model. Carrying it across a bare
    // model change made the backend reject the write (bare id and selection
    // disagree) — a 500 for a valid request on any suite that has a
    // selection. Keep it only while it still matches (a PATCH re-sending the
    // same `model` keeps it, and its marker); an explicit selection (or
    // `null`) below overrides.
    const storedSelection = input.modelSelection as
      | RequestedModelSelection
      | undefined;
    input.modelSelection = requestedSelectionIfMatches(
      storedSelection,
      input.modelId as string | undefined,
    );
    if (body.executionConfig.modelSelection !== undefined) {
      input.modelSelection = body.executionConfig.modelSelection ?? undefined;
      if (body.executionConfig.modelSelection && body.executionConfig.model === undefined) {
        input.modelId = body.executionConfig.modelSelection.modelId;
      }
    }
    // The conversion marker describes the STORED selection: it survives only
    // while that exact selection is what is written back (a PATCH re-sending
    // it by value keeps it).
    if (
      input.modelSelection === undefined ||
      storedSelection === undefined ||
      !sameRequestedSelection(input.modelSelection, storedSelection)
    ) {
      delete input.modelSelectionOrigin;
    }
    if (input.modelSelection === undefined) delete input.modelSelection;
    if (body.executionConfig.systemPrompt !== undefined)
      input.systemPrompt = body.executionConfig.systemPrompt;
    if (body.executionConfig.temperature !== undefined)
      input.temperature = body.executionConfig.temperature;
    try {
      await convexClient.mutation("hostConfigsV2:setSuiteConfig" as any, {
        suiteId,
        input,
        ...fileSyncArg(declaredSuiteId),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }
  }

  // Environment attachments go LAST. A non-empty list makes the suite
  // environment-based, and environment resolution then wins outright over every
  // legacy pointer this handler may have just edited — so applying it after
  // those edits lets one PATCH both refresh the rollback config AND switch the
  // suite onto environments, in that order. The mutation also enforces the
  // schedule-pin invariants (it refuses to strand an enabled schedule), which
  // surface here as 400s.
  if (body.environmentIds !== undefined) {
    try {
      await convexClient.mutation("testSuites:setSuiteEnvironments" as any, {
        suiteId,
        environmentIds: body.environmentIds,
        revision,
        ...fileSyncArg(declaredSuiteId),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }
  }

  return suiteResource(
    c,
    await readSuiteDetail(
      token,
      projectId,
      suiteId,
      vocabularyOf(c),
      "authorized",
    ),
  );
});

// POST /v1/projects/:projectId/eval-suites/:suiteId/environments
//
// APPEND one environment to the suite's attachments, if it is not already
// there.
//
// Distinct from `PATCH /eval-suites/{id}` with `environmentIds`, which REPLACES
// the whole list. An append built on the replace door is a read-modify-write
// across two round trips, and a concurrent attach landing in between is
// silently DETACHED. The compose-and-run path attaches on every launch, which
// makes that race ordinary rather than theoretical, so the append happens
// inside one backend transaction instead.
//
// Idempotent: attaching an already-attached environment reports
// `attached: false` and changes nothing, which is what lets a retried launch
// converge instead of erroring.
evals.post(
  "/projects/:projectId/eval-suites/:suiteId/environments",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    // Strict over the caller's own body (no synthesized path params), matching
    // the `additionalProperties: false` the spec publishes for it.
    const body = parseWithSchema(
      z.object({ environmentId: z.string().min(1) }).strict(),
      await readJsonObjectBody(c),
    );
    // Same gate as the path `suiteId` above. `attachEnvironment` validates this
    // as `v.id('projectEnvironments')`, and its rejection routes through the
    // WRITE translator below — which has no argument-validation branch, so it
    // lands on the terminal 500 rather than the 404 a shape failure deserves.
    const environmentId = requireConvexIdShape(
      body.environmentId,
      "environmentId",
      { scope: "v1.evals", notFoundMessage: "Environment not found" },
    );
    const token = await getConvexBearerForRequest(c);
    // Scope check first: Convex enforces membership, and this makes a valid id
    // from another of the caller's projects read as NOT_FOUND rather than
    // leaking across the scope the path declares.
    const suite = await readSuiteInProject(
      token,
      projectId,
      suiteId,
      "preflight",
    );
    // No marker to stand aside for: `attachEnvironment` takes no `fileSync`,
    // so a file sync cannot write here either.
    assertSuiteWritableViaApi(suite);

    const { convexClient } = createConvexClients(token);
    let result: { attached?: boolean; environmentIds?: unknown };
    try {
      result = (await convexClient.mutation(
        "testSuites:attachEnvironment" as any,
        { suiteId, environmentId },
      )) as { attached?: boolean; environmentIds?: unknown };
    } catch (error) {
      // Deploy skew: a backend without the atomic append. Named explicitly
      // rather than surfaced as a 500, because the caller has a real (if
      // racier) alternative in the replace door.
      const message = error instanceof Error ? error.message : String(error);
      if (/could not find public function/i.test(message)) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "This deployment cannot append a suite environment atomically yet. Set the full environment list instead (PATCH the suite with environmentIds).",
          { reason: "ATTACH_UNAVAILABLE" },
        );
      }
      throw translateConvexError(error, { resource: "Eval suite" });
    }
    return v1Resource(c, {
      suiteId,
      attached: result.attached === true,
      environmentIds: Array.isArray(result.environmentIds)
        ? result.environmentIds.map(String)
        : [],
    });
  },
);

// DELETE /v1/projects/:projectId/eval-suites/:suiteId
evals.delete("/projects/:projectId/eval-suites/:suiteId", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);
  let suite: SuiteDoc | null;
  try {
    suite = await readClient.query("testSuites:getTestSuite" as any, {
      suiteId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found"),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  // No CI-owned pre-check: deleting is lifecycle, not configuration, and the
  // backend allows it on a CI-owned suite (`suite.delete` is not a locked
  // action), so there is no refusal to move out of Convex.
  const { convexClient } = createConvexClients(token);
  try {
    await convexClient.mutation("testSuites:deleteTestSuite" as any, {
      suiteId,
      // Query param, for the same reason the case delete uses one.
      ...fileSyncArg(declaredSuiteIdOf(c)),
    });
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  return v1Resource(c, { id: suiteId, deleted: true });
});

// PATCH /v1/projects/:projectId/eval-suites/:suiteId/schedule
evals.patch("/projects/:projectId/eval-suites/:suiteId/schedule", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const body = parseWithSchema(scheduleSchema, await readJsonObjectBody(c));
  // The deployment switch, checked before anything is read. It answers 404,
  // not 403 (following the local-harness kill switch): an operator who turned
  // the feature off should not have the surface advertise that it exists.
  //
  // ENABLING ONLY. `enabled: false` falls through untouched, so a schedule
  // that is already firing can always be stopped — a gate that strands a live
  // schedule is worse than one that lets it be switched off. This single guard
  // covers the SDK client, the `set_eval_suite_schedule` MCP tool, the CLI and
  // proposal execution: all four self-dispatch through `/api/v1`.
  if (body.enabled && !SCHEDULED_EVALS_WRITE_ENABLED) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      "Scheduled runs are not available on this deployment.",
    );
  }
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);
  let suite: SuiteDoc | null;
  try {
    suite = await readClient.query("testSuites:getTestSuite" as any, {
      suiteId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found"),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  const declaredSuiteId = declaredSuiteIdOf(c, body);
  assertSuiteWritableViaApi(suite!, { declaredSuiteId });
  // Enabling reuses the suite's saved interval when none is supplied (one-click
  // re-enable after a disable). Only require an interval when there's no saved
  // one to fall back to.
  if (
    body.enabled &&
    body.intervalMinutes === undefined &&
    suite?.schedule?.intervalMinutes === undefined
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "intervalMinutes is required to enable scheduled runs (this suite has no saved interval).",
    );
  }
  // A scheduled run launches exactly ONE run, so an environment-based suite
  // pins one attached environment — resolved by the same authoritative rule the
  // run route uses (member, or auto-selected when the suite has exactly one).
  // Only on enable: `setSuiteSchedule` returns early on disable and would
  // silently drop a pin, so accepting one there would be a lie.
  let scheduleEnvironmentId: string | undefined;
  if (body.enabled) {
    scheduleEnvironmentId = await selectSuiteEnvironmentId({
      convexAuthToken: token,
      projectId,
      suite: suite!,
      requestedEnvironmentId: body.environmentId,
      hasServerOverride: false,
      serverField: "servers",
    });
  } else if (body.environmentId !== undefined) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "environmentId only applies when enabling a schedule. Disabling preserves the existing pin; send enabled: true with environmentId to repoint it.",
    );
  }

  const { convexClient } = createConvexClients(token);
  try {
    await convexClient.mutation("testSuites:setSuiteSchedule" as any, {
      suiteId,
      enabled: body.enabled,
      ...(body.intervalMinutes !== undefined
        ? { intervalMinutes: body.intervalMinutes }
        : {}),
      ...(scheduleEnvironmentId
        ? { environmentId: scheduleEnvironmentId }
        : {}),
      ...fileSyncArg(declaredSuiteId),
    });
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  return suiteResource(
    c,
    await readSuiteDetail(
      token,
      projectId,
      suiteId,
      vocabularyOf(c),
      "authorized",
    ),
  );
});

// GET /v1/projects/:projectId/eval-suites/:suiteId/cases
evals.get("/projects/:projectId/eval-suites/:suiteId/cases", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  let suite: SuiteDoc | null;
  let cases: CaseDoc[];
  let scopeVerified = false;
  try {
    suite = await convex.query("testSuites:getTestSuite" as any, { suiteId });
    requireProjectMatch(suite, projectId, "Eval suite");
    scopeVerified = true;
    cases = await convex.query("testSuites:listTestCases" as any, { suiteId });
  } catch (error) {
    throw translateConvexReadError(error, {
      ...scopedEvalReadOptions("Eval suite not found"),
      redactedIsRefusal: !scopeVerified,
    });
  }
  const listVocabulary = vocabularyOf(c);
  return v1PageJson(
    c,
    // Arrow, not a bare `.map(toCaseDto)`: `Array.prototype.map` passes the
    // INDEX as the second argument, which would have become the vocabulary.
    (cases ?? []).map((testCase) =>
      projectCaseDto(toCaseDto(testCase, listVocabulary), listVocabulary),
    ),
  );
});

/** Load a case and assert it belongs to the given suite + project. */
async function loadCaseInScope(
  convex: ReturnType<typeof createConvexClient>,
  projectId: string,
  suiteId: string,
  caseId: string,
  phase: EvalReadPhase,
): Promise<CaseDoc> {
  let testCase: CaseDoc | null;
  try {
    testCase = await convex.query("testSuites:getTestCase" as any, {
      testCaseId: caseId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval case not found", phase),
    );
  }
  if (!testCase || String(testCase.testSuiteId ?? "") !== suiteId) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Eval case not found");
  }
  requireProjectMatch(testCase, projectId, "Eval case");
  return testCase;
}

// GET /v1/projects/:projectId/eval-suites/:suiteId/cases/:caseId
evals.get(
  "/projects/:projectId/eval-suites/:suiteId/cases/:caseId",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const caseId = evalIdParam(c, "caseId", "Eval case");
    const convex = createConvexClient(await getConvexBearerForRequest(c));
    const testCase = await loadCaseInScope(
      convex,
      projectId,
      suiteId,
      caseId,
      "preflight",
    );
    return caseResource(c, testCase);
  },
);

// POST /v1/projects/:projectId/eval-suites/:suiteId/cases
evals.post("/projects/:projectId/eval-suites/:suiteId/cases", async (c) => {
  const projectId = c.req.param("projectId");
  const suiteId = evalIdParam(c, "suiteId", "Eval suite");
  const body = parseCreateCaseBody(c, await readJsonObjectBody(c));
  const title = assertCreatableCase(body);
  const token = await getConvexBearerForRequest(c);
  const readClient = createConvexClient(token);
  let suite: SuiteDoc | null;
  try {
    suite = await readClient.query("testSuites:getTestSuite" as any, {
      suiteId,
    });
  } catch (error) {
    throw translateConvexReadError(
      error,
      scopedEvalReadOptions("Eval suite not found"),
    );
  }
  requireProjectMatch(suite, projectId, "Eval suite");
  const declaredSuiteId = declaredSuiteIdOf(c, body);
  assertSuiteWritableViaApi(suite!, { declaredSuiteId });
  assertCasePolicyFieldsSupported(
    suite,
    body,
    "",
    countFieldNames(vocabularyOf(c)),
  );

  const defaultModels =
    body.models === undefined
      ? await defaultCaseModels(readClient, suiteId)
      : [];
  const args = buildCaseMutationArgs(body, {
    forCreate: true,
    defaultModels,
    vocabulary: vocabularyOf(c),
  });
  const { convexClient } = createConvexClients(token);
  // A single create is a batch of one, deliberately: it is the same contract,
  // so it gets the same default duplicate policy, the same warnings, the same
  // override audit and the same identity handling. Two routes into two
  // mutations is how the single and bulk paths would drift.
  const [item] = withMintedCaseIds<EvalCaseBatchItem>([
    { ...args, title, changeSource: "manual" },
  ]);
  let result: Awaited<ReturnType<typeof createEvalCasesInBatches>>;
  try {
    result = await createEvalCasesInBatches(convexClient, {
      suiteId,
      cases: [item],
      ...fileSyncArg(declaredSuiteId),
    });
  } catch (error) {
    throw translateConvexWriteError(error);
  }
  const failure = result.failed[0];
  if (failure) throw caseBatchFailureToWebError(failure);
  const committed = result.committed[0];
  if (!committed) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Case create returned neither a committed case nor a failure.",
    );
  }
  const created = await loadCaseInScope(
    createConvexClient(token),
    projectId,
    suiteId,
    String(committed.testCaseId),
    "authorized",
  );
  return caseResource(c, created, 201);
});

// POST /v1/projects/:projectId/eval-suites/:suiteId/cases/batch
//
// The bulk authoring surface: an agent converting a repo's test files, or an
// import, writes its cases in one call per chunk instead of one call per case.
// It is the SINGLE create repeated — same case body, same identity rules, same
// duplicate policy — so nothing here may grow a second meaning for a field the
// single route already defines.
evals.post(
  "/projects/:projectId/eval-suites/:suiteId/cases/batch",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const body = parseCreateCasesBatchBody(c, await readJsonObjectBody(c));

    // Every case is checked before the suite is even loaded: a batch with one
    // unusable body is a caller mistake about the whole request, and reporting
    // it after 99 siblings were authored would leave the caller reconciling a
    // partial write it cannot retry cleanly.
    const titles = body.cases.map((testCase, index) =>
      assertCreatableCase(testCase, `cases[${index}]: `),
    );

    const token = await getConvexBearerForRequest(c);
    const readClient = createConvexClient(token);
    let suite: SuiteDoc | null;
    try {
      suite = await readClient.query("testSuites:getTestSuite" as any, {
        suiteId,
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval suite not found"),
      );
    }
    requireProjectMatch(suite, projectId, "Eval suite");
    const declaredSuiteId = declaredSuiteIdOf(c, body);
    assertSuiteWritableViaApi(suite!, { declaredSuiteId });
    // Checked for EVERY case before any of them is authored, like
    // `assertCreatableCase` above: rejecting case 42 after 41 siblings landed
    // leaves the caller reconciling a partial write it cannot retry cleanly.
    const names = countFieldNames(vocabularyOf(c));
    body.cases.forEach((testCase, index) =>
      assertCasePolicyFieldsSupported(
        suite,
        testCase,
        `cases[${index}]: `,
        names,
      ),
    );

    // Read once for the whole batch: every item in one request negotiated the
    // same vocabulary, and re-reading a header per case would only invite the
    // two to drift.
    const batchVocabulary = vocabularyOf(c);

    // Resolved at most ONCE for the whole batch, and only when some case
    // actually needs it — the single route's per-call lookup would otherwise
    // become 100 identical queries.
    const defaultModels = body.cases.some((tc) => tc.models === undefined)
      ? await defaultCaseModels(readClient, suiteId)
      : [];

    // A retry of an interrupted import must land on the same rows rather than
    // authoring the suite's cases twice. Discriminate by the caller's declared
    // id when there is one — it is stable across retries by construction — and
    // by position otherwise, which a verbatim retry also reproduces. Position
    // is an idempotency discriminator only; it never becomes an identity.
    const turnKey = readIdempotencyKey(c);
    const operationKey = turnKey
      ? deriveOperationIdempotencyKey(turnKey, "create_eval_cases", {
          projectId,
          suiteId,
        })
      : undefined;

    const items = withMintedCaseIds<EvalCaseBatchItem>(
      body.cases.map((testCase, index) => {
        const args = buildCaseMutationArgs(testCase, {
          forCreate: true,
          defaultModels,
          vocabulary: batchVocabulary,
        });
        return {
          ...args,
          title: titles[index],
          changeSource: "manual",
          ...(operationKey
            ? {
                idempotencyKey: deriveItemIdempotencyKey(
                  operationKey,
                  testCase.id ? `id:${testCase.id}` : `index:${index}`,
                ),
              }
            : {}),
        };
      }),
    );

    const { convexClient } = createConvexClients(token);
    let result: Awaited<ReturnType<typeof createEvalCasesInBatches>>;
    try {
      result = await createEvalCasesInBatches(convexClient, {
        suiteId,
        cases: items,
        ...(body.duplicatePolicy
          ? { duplicatePolicy: body.duplicatePolicy }
          : {}),
        ...(body.overrideReason ? { overrideReason: body.overrideReason } : {}),
        ...fileSyncArg(declaredSuiteId),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }

    // Committed entries are summaries, not full case DTOs. Reading back 100
    // cases to echo bodies the caller just sent is 100 queries for data it
    // already has; `id` is what it cannot know without asking, and `index` is
    // what lets it line each result up against its own list.
    return v1Resource(
      c,
      {
        created: result.committed.map((entry) => ({
          index: entry.index,
          id: String(entry.testCaseId),
          ...(entry.caseId ? { declaredId: entry.caseId } : {}),
          title: entry.title,
          // True when an idempotent retry landed on a case the first attempt
          // had already authored — nothing new was written.
          replayed: entry.replayed,
          ...(entry.warnings?.length ? { warnings: entry.warnings } : {}),
        })),
        // Per-item failures are DATA, not an error response: the siblings that
        // committed really did commit, and a 4xx for the whole call would tell
        // the caller to retry writes that already landed.
        failed: result.failed.map((entry) => ({
          index: entry.index,
          ...(entry.title ? { title: entry.title } : {}),
          ...(entry.caseId ? { declaredId: entry.caseId } : {}),
          code: entry.code,
          message: entry.message,
        })),
        // The policy audit: an unrecognized value coerces to `block`, and the
        // coercion is reported here rather than silently applied.
        duplicatePolicy: result.duplicatePolicy,
        ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      },
      201,
    );
  },
);

// PATCH /v1/projects/:projectId/eval-suites/:suiteId/cases/:caseId
evals.patch(
  "/projects/:projectId/eval-suites/:suiteId/cases/:caseId",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const caseId = evalIdParam(c, "caseId", "Eval case");
    const body = parseUpdateCaseBody(c, await readJsonObjectBody(c));
    const token = await getConvexBearerForRequest(c);
    const existing = await loadCaseInScope(
      createConvexClient(token),
      projectId,
      suiteId,
      caseId,
      "preflight",
    );
    // The CASE was loaded above; the SUITE was not. It is read for the
    // CI-owned pre-check, which needs it even for a file sync (a marker on an
    // SDK-created suite can never succeed), and for the policy-field check
    // (both create paths already read it for their scope guard, so a PATCH was
    // the one door through which an inert `repetitions` could still reach
    // storage).
    const declaredSuiteId = declaredSuiteIdOf(c, body);
    const suite = await readSuiteInProject(
      token,
      projectId,
      suiteId,
      "authorized",
    );
    assertSuiteWritableViaApi(suite, { declaredSuiteId });
    if (body.repetitions !== undefined || body.passThreshold !== undefined) {
      assertCasePolicyFieldsSupported(
        suite,
        body,
        "",
        countFieldNames(vocabularyOf(c)),
      );
    }
    const args = buildCaseMutationArgs(body, {
      forCreate: false,
      existingCaseType:
        typeof existing.caseType === "string" ? existing.caseType : undefined,
      existingSteps: existing.steps,
      existingMatchOptions: existing.matchOptions,
      existingModels: existing.models,
      existingProbeConfig: existing.probeConfig,
      existingAdvancedConfig: existing.advancedConfig,
      vocabulary: vocabularyOf(c),
    });
    const { convexClient } = createConvexClients(token);
    let updated: CaseDoc | null | undefined;
    try {
      updated = await convexClient.mutation(
        "testSuites:updateTestCase" as any,
        {
          testCaseId: caseId,
          changeSource: "manual",
          ...(body.accounts !== undefined ? {
            accounts: accountSelectionsForStorage(body.accounts),
          } : {}),
          ...args,
          ...fileSyncArg(declaredSuiteId),
        },
      );
    } catch (error) {
      throw translateConvexWriteError(error);
    }
    // updateTestCase returns the updated doc, but re-read if a deploy ever
    // returns void so we never call toCaseDto on undefined (→ 500).
    if (!updated) {
      updated = await loadCaseInScope(
        createConvexClient(token),
        projectId,
        suiteId,
        caseId,
        "authorized",
      );
    }
    return caseResource(c, updated);
  },
);

// DELETE /v1/projects/:projectId/eval-suites/:suiteId/cases/:caseId
evals.delete(
  "/projects/:projectId/eval-suites/:suiteId/cases/:caseId",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const caseId = evalIdParam(c, "caseId", "Eval case");
    const token = await getConvexBearerForRequest(c);
    await loadCaseInScope(
      createConvexClient(token),
      projectId,
      suiteId,
      caseId,
      "preflight",
    );
    // A QUERY PARAM, not a body: this DELETE reads no body at all, and giving
    // one route a body-carrying delete while its siblings have none is a shape
    // callers get wrong.
    const declaredSuiteId = declaredSuiteIdOf(c);
    assertSuiteWritableViaApi(
      await readSuiteInProject(token, projectId, suiteId, "authorized"),
      { declaredSuiteId },
    );
    const { convexClient } = createConvexClients(token);
    try {
      await convexClient.mutation("testSuites:deleteTestCase" as any, {
        testCaseId: caseId,
        ...fileSyncArg(declaredSuiteId),
      });
    } catch (error) {
      throw translateConvexWriteError(error);
    }
    return v1Resource(c, { id: caseId, deleted: true });
  },
);

// POST /v1/projects/:projectId/eval-suites/:suiteId/cases/generate
// AI-generate cases from the suite's server tools and persist them. Needs a
// live MCP connection (tool discovery) — the only edit route that does. Spends
// org credits. Synchronous: connect, generate, persist, disconnect, respond.
evals.post(
  "/projects/:projectId/eval-suites/:suiteId/cases/generate",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const body = parseWithSchema(
      generateCasesSchema,
      await readJsonObjectBody(c),
    );
    const mode = body.mode ?? "normal";
    const token = await getConvexBearerForRequest(c);
    // Generation is the one spend whose expensive step (the LLM call) happens
    // outside any mutation. With a key, the route becomes replayable: the
    // drafts are recorded in a backend ledger BEFORE cases are persisted, so a
    // retry (a proposal reclaim, a redelivered click) replays the recorded
    // drafts instead of spending credits again — and each case is persisted
    // under a derived per-item key, so the persistence loop is resumable.
    // The HEADER wins over any body value. Both are caller-supplied, but the
    // header is the transport-level channel unattended clients use, and it is
    // the one the agent adapter controls — a body key could otherwise be
    // shaped by model output.
    //
    // `readAnyIdempotencyKey` and not `readIdempotencyKey`: the SDK client
    // puts `options.idempotencyKey` on a bare `idempotency-key` header, so
    // reading only the prefixed spelling would ignore an SDK caller's key and
    // re-spend on the retry while the caller watched a key go out. This route
    // is the one with the most to lose from that.
    const idempotencyKey = readAnyIdempotencyKey(c) ?? body.idempotencyKey;

    // Project-scope guard.
    const readClient = createConvexClient(token);
    let suite: SuiteDoc | null;
    try {
      suite = await readClient.query("testSuites:getTestSuite" as any, {
        suiteId,
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval suite not found"),
      );
    }
    requireProjectMatch(suite, projectId, "Eval suite");
    // Authoring takes no file-sync marker, so a CI-owned suite is refused
    // here, before tool discovery connects its servers.
    assertSuiteWritableViaApi(suite!);

    // Which environment (if any) this generation reads tools from — the same
    // attachment-authoritative rule the run route applies, evaluated BEFORE
    // tool discovery and before any credit is spent. An environment-based suite
    // that fell through to the legacy saved selection would generate cases
    // against the rollback server set, i.e. against tools its runs never see.
    const environmentId = await selectSuiteEnvironmentId({
      convexAuthToken: token,
      projectId,
      suite: suite!,
      requestedEnvironmentId: body.environmentId,
      hasServerOverride: (body.servers?.length ?? 0) > 0,
      serverField: "servers",
    });

    // Resolve the servers to discover tools from: the environment's closed set,
    // else an explicit override, else the suite's saved selection. An override
    // may be server names OR IDs (the API is the contract — don't assume the
    // SDK pre-resolved), so map to IDs here; batch authorization in
    // createAuthorizedManager only accepts Convex IDs.
    let serverIds = body.servers;
    let serverNames: string[] | undefined;
    if (environmentId) {
      let launch: ResolvedEnvironmentForLaunch;
      try {
        launch = await resolveEnvironmentForLaunch(readClient, {
          serverSource: EVAL_LAUNCH_SERVER_SOURCE,
          projectId,
          environmentId,
        });
      } catch (error) {
        throw translateEnvironmentResolveError(error);
      }
      serverIds = environmentServerIds(launch);
      serverNames = environmentServerNames(launch);
    } else if (!serverIds || serverIds.length === 0) {
      const selection = await fetchSuiteRunServerSelection(
        token,
        suiteId,
        undefined,
        "authorized",
      );
      serverIds = selection.serverIds;
      serverNames = selection.serverNames;
    } else {
      const resolved = await resolveProjectServerSelectors(
        readClient,
        projectId,
        serverIds,
      );
      serverIds = resolved.serverIds;
      serverNames = resolved.serverNames;
    }

    // Only what the CALLER asked for, for the same reason as `cases/import`:
    // the backend hashes the job input to decide whether a replayed
    // idempotency key is the same request, so resolving the suite's model here
    // made a retry after a suite model change look like a different request.
    // A case with no models inherits the suite's model at run time anyway.
    const caseModels = body.caseModels?.map(toPersistedModelEntry);

    return startAuthoringJobAndAwait(c, {
      token,
      readClient,
      projectId,
      suiteId,
      serverIds: serverIds ?? [],
      serverNames,
      startFailureMessage: "Could not start generation.",
      job: {
        source: "generation",
        instructions: "Generate cases for the suite's authorized tools.",
        options: {
          mode,
          // Omitted, not `undefined`: its presence is part of the hash.
          ...(caseModels ? { caseModels } : {}),
          caseMix: body.caseMix,
          varyUserStyles: body.varyUserStyles,
        },
      },
      requestKey: idempotencyKey ?? randomUUID(),
    });
  },
);

/**
 * Author eval cases from a document the caller supplies.
 *
 * The sibling of `cases/generate`: generation invents cases from the suite's
 * tools, import reads them out of something a person already wrote. Both run
 * the same backend authoring job, so both answer the same shape — and both
 * discover tools first, so the authored cases are grounded in tools the suite
 * can actually call rather than names the model liked.
 */
evals.post(
  "/projects/:projectId/eval-suites/:suiteId/cases/import",
  async (c) => {
    const projectId = c.req.param("projectId");
    const suiteId = evalIdParam(c, "suiteId", "Eval suite");
    const body = parseWithSchema(
      importCasesSchema,
      await readJsonObjectBody(c),
    );
    const token = await getConvexBearerForRequest(c);
    // Header over body, for the reason `cases/generate` spells out: the header
    // is the channel unattended clients and the agent adapter control, and a
    // body key could be shaped by model output. Import spends per call, so a
    // dropped key means paying to author the same document twice.
    const idempotencyKey = readAnyIdempotencyKey(c) ?? body.idempotencyKey;

    const readClient = createConvexClient(token);
    let suite: SuiteDoc | null;
    try {
      suite = await readClient.query("testSuites:getTestSuite" as any, {
        suiteId,
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Eval suite not found"),
      );
    }
    requireProjectMatch(suite, projectId, "Eval suite");
    // Same refusal and reason as `cases/generate`.
    assertSuiteWritableViaApi(suite!);

    const environmentId = await selectSuiteEnvironmentId({
      convexAuthToken: token,
      projectId,
      suite: suite!,
      requestedEnvironmentId: body.environmentId,
      hasServerOverride: (body.servers?.length ?? 0) > 0,
      serverField: "servers",
    });

    let serverIds = body.servers;
    let serverNames: string[] | undefined;
    if (environmentId) {
      let launch: ResolvedEnvironmentForLaunch;
      try {
        launch = await resolveEnvironmentForLaunch(readClient, {
          // Same projection `cases/generate` and the run path resolve with.
          // Omitting it read the environment's servers differently from the
          // way the run will, so an env-backed suite authored cases against
          // one tool catalog and then ran against another.
          serverSource: EVAL_LAUNCH_SERVER_SOURCE,
          projectId,
          environmentId,
        });
      } catch (error) {
        throw translateEnvironmentResolveError(error);
      }
      serverIds = environmentServerIds(launch);
      serverNames = environmentServerNames(launch);
    } else if (!serverIds || serverIds.length === 0) {
      const selection = await fetchSuiteRunServerSelection(
        token,
        suiteId,
        undefined,
        "authorized",
      );
      serverIds = selection.serverIds;
      serverNames = selection.serverNames;
    } else {
      const resolved = await resolveProjectServerSelectors(
        readClient,
        projectId,
        serverIds,
      );
      serverIds = resolved.serverIds;
      serverNames = resolved.serverNames;
    }

    // Only what the CALLER asked for. A case with no models inherits the
    // suite's model at run time (see `defaultCaseModels`), so resolving it
    // here buys nothing and costs idempotency: the backend hashes the job
    // input to decide whether a replayed key is the same request, so a suite
    // whose model changed between a timeout and the retry turned the retry
    // into "Idempotency key was reused with a different request" — for a
    // caller who had sent byte-identical bytes both times.
    const caseModels = body.caseModels?.map(toPersistedModelEntry);

    return startAuthoringJobAndAwait(c, {
      token,
      readClient,
      projectId,
      suiteId,
      serverIds: serverIds ?? [],
      serverNames,
      startFailureMessage: "Could not start the import.",
      job: {
        source: "import",
        content: body.content,
        // A pasted document has no file behind it; the name is only the label
        // a reviewer sees on the case.
        fileName: body.fileName ?? "import.txt",
        // Omitted, not `undefined`: the key's presence is part of what the
        // backend hashes for idempotency.
        options: caseModels ? { caseModels } : {},
      },
      requestKey: idempotencyKey ?? randomUUID(),
      commit: {
        ...(body.duplicatePolicy
          ? { duplicatePolicy: body.duplicatePolicy }
          : {}),
        ...(body.overrideReason ? { overrideReason: body.overrideReason } : {}),
      },
    });
  },
);

// Versioned authoring jobs retain full steps. A read never commits drafts.
evals.get(
  "/projects/:projectId/eval-suites/:suiteId/authoring/:jobId",
  async (c) => {
    const convex = createConvexClient(await getConvexBearerForRequest(c));
    let job: Record<string, unknown> | null;
    try {
      job = await convex.query("evalAuthoringState:status" as any, {
        jobId: evalIdParam(c, "jobId", "Authoring job"),
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Authoring job not found."),
      );
    }
    if (
      !job ||
      job.projectId !== c.req.param("projectId") ||
      job.suiteId !== c.req.param("suiteId")
    )
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        "Authoring job not found.",
      );
    return v1Resource(c, job);
  },
);
evals.post(
  "/projects/:projectId/eval-suites/:suiteId/authoring/:jobId/commit",
  async (c) => {
    const token = await getConvexBearerForRequest(c);
    const { convexClient: convex } = createConvexClients(token);
    let job: Record<string, unknown> | null;
    try {
      job = await convex.query("evalAuthoringState:status" as any, {
        jobId: evalIdParam(c, "jobId", "Authoring job"),
      });
    } catch (error) {
      throw translateConvexReadError(
        error,
        scopedEvalReadOptions("Generated authoring job not found."),
      );
    }
    const suiteId = c.req.param("suiteId");
    // The app's Markdown flow is deliberately not committable from here: its
    // drafts exist so a person reviews them, and an API commit would decide on
    // their behalf. API import uses `source: "import"` and passes.
    if (
      !job ||
      job.projectId !== c.req.param("projectId") ||
      job.suiteId !== suiteId ||
      job.source === "markdown"
    )
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        "Generated authoring job not found.",
      );
    const commit = parseWithSchema(
      commitAuthoringJobSchema,
      await readJsonObjectBody(c),
    );
    // Defense in depth: the backend refuses a CI-owned suite when the job
    // starts, and the status read above refuses one with a `declaredSuiteId`
    // (not an SDK-owned one), so none reaches this line today. This keeps a
    // later change to those checks from saving drafts into one.
    assertSuiteWritableViaApi(
      await readSuiteInProject(
        token,
        c.req.param("projectId"),
        suiteId,
        "authorized",
      ),
    );
    return completeGeneratedAuthoringJob(c, convex, job, suiteId, commit);
  },
);

/**
 * Start a backend authoring job for this suite and answer the caller.
 *
 * Both authoring entry points — generation from the suite's tools, import from
 * a supplied document — do the identical dance: connect the authorized
 * servers, freeze a tool snapshot, hand the job to the backend, then wait a
 * short while so a caller that can block gets its cases in the same response.
 * Only the job payload differs. Keeping the dance in one place is what stops
 * the two from drifting on the parts that matter: the snapshot is captured
 * before any spend, the manager is always disconnected, and a caller's
 * disconnect never cancels a job the backend has already accepted.
 */
/**
 * A refusal the BACKEND owns, kept as the refusal it is.
 *
 * Generation used to answer its own 429 with `RATE_LIMITED` and a
 * `Retry-After`, which is what the spec publishes and what the SDK and CLI
 * tell a caller to wait for. Routing every start through the authoring job
 * would have turned that into `SERVER_UNREACHABLE` with no window — a
 * retryable, attributable refusal reported as our fault. 5xx is left alone:
 * the module this defers to is deliberately 4xx-only.
 */
function authoringRefusal(
  response: Response,
  bodyText: string,
  args: { startFailureMessage: string },
  message: string | undefined,
): Error {
  return (
    upstreamRefusalRouteError({
      status: response.status,
      bodyText,
      message,
      fallbackMessage: args.startFailureMessage,
      retryAfter: upstreamRetryAfter(response),
    }) ??
    new WebRouteError(
      response.status as any,
      ErrorCode.SERVER_UNREACHABLE,
      message ?? args.startFailureMessage,
    )
  );
}

async function startAuthoringJobAndAwait(
  c: Context,
  args: {
    token: string;
    readClient: ReturnType<typeof createConvexClient>;
    projectId: string;
    serverIds: string[];
    suiteId: string;
    serverNames: string[] | undefined;
    requestKey: string;
    /** Source-specific fields: `source`, the document or instructions, options. */
    job: Record<string, unknown>;
    startFailureMessage: string;
    /** Commit-time duplicate handling, forwarded when the job finishes here. */
    commit?: { duplicatePolicy?: string; overrideReason?: string };
  },
) {
  const { manager } = await createAuthorizedManager(
    callerContextFromHono(c),
    args.token,
    args.projectId,
    args.serverIds,
    WEB_CALL_TIMEOUT_MS,
    undefined,
    undefined,
    {
      serverNames: args.serverNames,
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
    },
  );
  let toolSnapshot;
  try {
    ({ toolSnapshot } = await captureToolSnapshotForEvalAuthoring(
      manager,
      args.serverIds,
    ));
  } finally {
    await manager.disconnectAllServers();
  }
  const response = await fetch(
    `${requireConvexHttpUrl()}/eval-authoring/v1/jobs`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.token}`,
        // Omitted, never sent empty, without a credential: the backend then
        // authors on the caller's own sign-in.
        ...serviceCredentialHeaders(),
      },
      body: JSON.stringify({
        version: 1,
        ...(c.get("workosApiKeyId")
          ? { apiKeyId: c.get("workosApiKeyId") }
          : {}),
        projectId: args.projectId,
        suiteId: args.suiteId,
        requestKey: args.requestKey,
        toolSnapshot,
        ...args.job,
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  const bodyText = await response.text();
  let job;
  try {
    job = JSON.parse(bodyText);
  } catch {
    // A 4xx can still be a refusal the backend owns even when the body is not
    // JSON (a WAF page, a proxy error), so classify before calling it ours.
    if (!response.ok)
      throw authoringRefusal(response, bodyText, args, undefined);
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      "The case authoring service returned an invalid response.",
    );
  }
  if (!response.ok)
    throw authoringRefusal(
      response,
      bodyText,
      args,
      typeof job.error === "string" ? job.error : undefined,
    );
  // Compatibility callers may wait briefly; their disconnect never cancels the job.
  const waitUntil = Date.now() + 15_000;
  while (!c.req.raw.signal.aborted && Date.now() < waitUntil) {
    const status = await args.readClient.query(
      "evalAuthoringState:status" as any,
      { jobId: job.jobId },
    );
    if (!status)
      throw new WebRouteError(
        404,
        ErrorCode.NOT_FOUND,
        "Authoring job not found.",
      );
    if (status.status !== "pending") {
      const { convexClient } = createConvexClients(args.token);
      return completeGeneratedAuthoringJob(
        c,
        convexClient,
        status,
        args.suiteId,
        args.commit,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return v1Resource(
    c,
    {
      ...job,
      generationModel: "anthropic/claude-haiku-4.5",
      created: [],
      counts: { normal: 0, negative: 0 },
    },
    202,
  );
}

/**
 * Where a person finishes the drafts this commit could not.
 *
 * A skipped draft is not lost — it stays on the job, uncommitted. Handing back
 * a link to it is what lets an agent stop: the alternative is re-sending the
 * whole document, which re-authors and re-bills every case in it, and a
 * reworded case is not caught as a duplicate.
 */
function authoringReviewUrl(suiteId: string, jobId: string): string {
  // A self-hosted deployment that set its public origin is reached there by
  // the person opening this link; `LOCAL_SERVER_ADDR` is the fallback for the
  // local inspector, where localhost IS the address.
  const origin = HOSTED_MODE
    ? MCPJAM_HOSTED_ORIGIN
    : (MCPJAM_PUBLIC_ORIGIN ?? LOCAL_SERVER_ADDR);
  return `${origin}/evaluate/suite/${encodeURIComponent(
    suiteId,
  )}?importJob=${encodeURIComponent(jobId)}`;
}

async function completeGeneratedAuthoringJob(
  c: Context,
  convex: ReturnType<typeof createConvexClients>["convexClient"],
  job: any,
  suiteId: string,
  commit?: { duplicatePolicy?: string; overrideReason?: string },
) {
  if (job.status !== "completed")
    return v1Resource(c, {
      jobId: job.jobId,
      status: job.status,
      ...(job.error ? { error: job.error } : {}),
    });
  const cases: EvalCaseBatchItem[] = [];
  const skipped = [];
  for (const value of job.drafts ?? []) {
    const parsed = evalAuthoringDraftSchema.safeParse(value);
    if (!parsed.success) {
      // One unreadable draft is a skip, not a reason to drop the whole commit.
      skipped.push({
        title:
          (value as { case?: { title?: string } })?.case?.title ??
          "Untitled case",
        error: "This draft could not be read. Retry the failed cases.",
      });
      continue;
    }
    const draft = parsed.data;
    // The same rule the app applies, from the same function, so the two cannot
    // drift: a case the model was unsure about is not saved unattended.
    //
    // The old test was `issue.blocking`, which no validation issue sets any
    // more, so the branch was dead: a case naming a tool that does not exist
    // was saved silently here while the app held it back behind "Save anyway".
    const checkReason = authoringDraftCheckReason(draft);
    if (checkReason) {
      // Name the reason. "Review this draft in the suite" told a CLI user that
      // something was wrong without saying what, so the only way to learn it
      // was to open a browser.
      skipped.push({
        title: draft.case.title,
        error: `${checkReason}. Open the review link to read it and save it anyway.`,
      });
      continue;
    }
    await convex.mutation("evalAuthoringState:acceptDraft" as any, {
      draftId: draft.draftId,
      revision: draft.revision,
      // Additions are IN the steps this draft is made of, so accepting the
      // draft accepts them, exactly as pressing save does in the app. Sending
      // `[]` made the backend refuse every draft the model had completed, and
      // the review link it handed back led to a one-click save of the case we
      // had just declined to write.
      acceptedAdditionIds: draft.additions.map((addition) => addition.id),
    });
    cases.push(
      await convex.mutation("evalAuthoringState:prepareCommit" as any, {
        draftId: draft.draftId,
        revision: draft.revision,
        caseId: mintCaseId(),
      }),
    );
  }
  const saved = cases.length
    ? await createEvalCasesInBatches(convex, {
        suiteId,
        cases,
        ...(commit?.duplicatePolicy
          ? { duplicatePolicy: commit.duplicatePolicy as never }
          : {}),
        ...(commit?.overrideReason
          ? { overrideReason: commit.overrideReason }
          : {}),
      })
    : { committed: [], failed: [] };
  const ids = [
    ...new Set<string>([
      ...(job.committedCaseIds ?? []),
      ...saved.committed.map((entry) => entry.testCaseId),
    ]),
  ];
  const reads = await Promise.allSettled(
    ids.map((testCaseId) =>
      convex.query("testSuites:getTestCase" as any, { testCaseId }),
    ),
  );
  const docs = reads.flatMap((read) =>
    read.status === "fulfilled" && read.value ? [read.value] : [],
  );
  const vocabulary = vocabularyOf(c);
  const unfinished = [
    ...skipped,
    ...saved.failed.map((failure) => ({
      title: failure.title ?? cases[failure.index]?.title ?? "Untitled case",
      error: failure.message,
    })),
  ];
  return v1Resource(c, {
    jobId: job.jobId,
    status: job.status,
    generationModel: "anthropic/claude-haiku-4.5",
    created: docs.map((doc) =>
      projectCaseDto(toCaseDto(doc, vocabulary), vocabulary),
    ),
    counts: {
      normal: docs.filter((doc) => !doc.isNegativeTest).length,
      negative: docs.filter((doc) => doc.isNegativeTest).length,
    },
    skipped: unfinished,
    ...(unfinished.length
      ? { reviewUrl: authoringReviewUrl(suiteId, job.jobId) }
      : {}),
    ...(job.error ? { error: job.error } : {}),
  });
}

export default evals;
