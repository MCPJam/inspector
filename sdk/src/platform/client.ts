import type {
  HeldConnectorList,
  HeldSendResult,
  SettleHeldSendBody,
} from "./held-connectors.js";
import type { z } from "zod";
import {
  exploreEvalGoalsSchema,
  reviewEvalGoalsSchema,
  decideEvalGoalSchema,
  goalReviewSchema,
} from "./goal-discovery.js";
import {
  evalCoverageQuerySchema,
  type ProjectCoverageRow,
} from "./eval-coverage.js";
import type {
  PlanEvalBenchmarkBody,
  RunEvalBenchmarkBody,
  PinEvalBenchmarkJourneyBody,
  PlatformBenchmarkPlan,
  PlatformBenchmarkRun,
} from "./eval-benchmarks.js";
import type {
  ChatApprovalDecision,
  ChatMessageInput,
  ChatTurnInputResponse,
  PlatformChatApprovalState,
  PlatformChatTurnInputState,
} from "./chat-turn-approval-types.js";
import { MCPJAM_CLOUD_API_URL } from "../deployment/address.js";
import { widgetSessionPath } from "./widget-session-types.js";
import { getAuthBeforeDeadline } from "./request-auth.js";
import { ReportClient } from "./report-client.js";
import type {
  EvalPersonaAccountScope,
  EvalPersonaAccountChange,
  PlatformEvalPersonaAccounts,
} from "./eval-persona-accounts.js";
import type {
  EstimateEvalJourneyBody,
  PlatformEvalJourneyEstimate,
  RunEvalJourneyBody,
  PlatformEvalJourneyRun,
  AdoptEvalJourneyBody,
  PlatformEvalJourneyHead,
  PlatformEvalJourneyPin,
  PlatformEvalJourneyRevision,
  PlatformSavedEvalJourney,
  SaveEvalJourneyBody,
} from "./eval-journeys.js";
import type { PlatformFeatureReport } from "./features.js";
import type {
  PlatformWidgetSessionTarget,
  PlatformWidgetSessionCreateBody,
  PlatformWidgetSessionCreated,
  PlatformWidgetAction,
  PlatformWidgetSessionActionResult,
  PlatformWidgetSessionSnapshot,
  PlatformWidgetSessionStepBody,
  PlatformWidgetSessionStepResult,
  PlatformWidgetSessionClosed,
  PlatformWidgetRenderBody,
} from "./widget-session-types.js";
import type {
  JudgeBacktestRequest,
  JudgeBacktestReport,
} from "../contract/judge-backtest.js";
import type {
  EvalBacktestDraft,
  EvalBacktestContinuation,
  EvalBacktestReport,
} from "../contract/eval-backtest.js";
import type {
  PlatformSessionBrowserBodies,
  PlatformSessionBrowserResults,
} from "./types.js";
import type {
  PlatformSessionBrowserOperation,
  PlatformSessionBrowserOpened,
  PlatformBrowserToolPolicy,
} from "./types.js";
import type { ModelSelection } from "../host-config/model-selection.js";
import type { PlatformExperimentLaunch } from "./climb-types.js";
import { PlatformApiError } from "./errors.js";
import {
  rateLimitRetryDelayMs,
  waitUnlessAborted,
} from "./rate-limit-retry.js";
import { asciiJson, clientDeclarationHeaders } from "./client-declaration.js";
import { readSdkVersion } from "../sdk-version.js";
import type {
  PlatformGoalLineage,
  PlatformGoalLineageUpdate,
} from "./goal-lineage.js";
import type {
  PlatformScenarioSummary,
  PlatformScenarioDetail,
  PlatformGoal,
  PlatformGoalArchived,
  PlatformGoalJudgeWrite,
  PlatformGoalRun,
  PlatformGoalRunCanceled,
  PlatformGoalRunLaunched,
  PlatformGoalRunSession,
  PlatformStudy,
  PlatformStudyDeleted,
  PlatformStudyDetail,
  PlatformStudyInsightsRequested,
  PlatformStudySession,
  PlatformStudySessionDetail,
  PlatformStudySummary,
  PlatformStudyUpdated,
  PlatformChatSession,
  PlatformChatSessionDetail,
  PlatformChatSessionTrace,
  PlatformChatTurn,
  PlatformWidgetRender,
  PlatformDoctorReport,
  PlatformEvalIteration,
  PlatformEvalIterationOriginResult,
  PlatformEvalRun,
  PlatformEvalRunDecisionSummary,
  PlatformEvalRouteFacts,
  PlatformEvalServerFacts,
  PlatformEvalDescriptionExperiment,
  PlatformEvalStageAnalytics,
  PlatformEvalRunGate,
  PlatformGateWaiverRead,
  PlatformGateWaiverWriteResult,
  PlatformEvalRunFindingsBuildRequested,
  PlatformEvalRunInsightsCanceled,
  PlatformEvalRunInsightsRequested,
  PlatformAdhocEnvironmentBody,
  PlatformAdhocEnvironmentEnsured,
  PlatformEnvironmentNameBody,
  PlatformEvalSuiteEnvironmentAttached,
  PlatformEvalRunJudgeRequested,
  PlatformEvalCheckRepos,
  PlatformEvalCheckRepoConnected,
  PlatformEvalRunCreated,
  PlatformEvalRunDisclosure,
  PlatformEvalRunRerunBody,
  PlatformEvalRunRerunCreated,
  PlatformEvalRunRerunPreview,
  PlatformEvalRunGroupCreated,
  PlatformEvalCase,
  PlatformEvalCaseBatchResult,
  PlatformEvalCaseDeleted,
  PlatformEvalCasesGenerated,
  PlatformEvalCasesImported,
  PlatformEvalSuite,
  PlatformEvalSuiteCreated,
  PlatformEvalVerdictPolicyDefaults,
  PlatformFileOwnedEvalSuiteSynced,
  PlatformEvalSuiteDeleted,
  PlatformEvalSuiteDetail,
  PlatformEvalSuiteRevision,
  PlatformEvalStepsPage,
  PlatformComputerAttached,
  PlatformComputerReset,
  PlatformEnvironment,
  PlatformJourney,
  PlatformJourneyRun,
  PlatformJourneyRunSession,
  PlatformJourneyRunCanceled,
  PlatformJourneyRunLaunched,
  PlatformCapabilities,
  PlatformFindingDismissed,
  PlatformGenerationDrafts,
  PlatformJourneyArchived,
  PlatformPersona,
  PlatformPersonaDeleted,
  PlatformSecret,
  PlatformSecretDeleted,
  PlatformSpendBudget,
  PlatformTraceDestination,
  PlatformTraceDestinationBackfillJob,
  PlatformTraceDestinationDeleted,
  PlatformTraceDestinationResumed,
  PlatformTraceDestinationTestScheduled,
  PlatformRunCompare,
  PlatformRunScorecard,
  PlatformGuestExecution,
  PlatformScenario,
  PlatformUserTestingInsightsRequested,
  PlatformUserTestingScenario,
  PlatformUserTestingScenarioDetail,
  PlatformUserTestingSession,
  PlatformUserTestingSessionDetail,
  PlatformSwarm,
  PlatformSwarmArchived,
  PlatformSwarmFinding,
  PlatformSwarmOverview,
  PlatformSwarmRunInsights,
  PlatformSwarmRunInsightsCanceled,
  PlatformSwarmRunInsightsRequested,
  PlatformWaveInsights,
  PlatformWaveInsightsCanceled,
  PlatformWaveInsightsRequested,
  PlatformScenarioDeleted,
  PlatformEnvironmentCreateBody,
  PlatformEnvironmentCapabilities,
  PlatformEnvironmentResolved,
  PlatformEnvironmentUpdateBody,
  PlatformImage,
  PlatformImageBlueprintValidation,
  PlatformImageBuild,
  PlatformImageBuildStarted,
  PlatformImageDeleted,
  PlatformClient,
  PlatformClientDeleted,
  PlatformClientDetail,
  PlatformClientImpact,
  PlatformHost,
  PlatformHostDeleted,
  PlatformHostDetail,
  PlatformFeedbackReceipt,
  PlatformFeedbackRequest,
  PlatformMe,
  PlatformModel,
  PlatformOrganization,
  PlatformPage,
  PlatformPlugin,
  PlatformProjectSkill,
  PlatformProjectSkillDetail,
  PlatformPluginVersion,
  PlatformProject,
  PlatformServerConnection,
  PlatformServerConnectionCreateBody,
  PlatformProjectServer,
  PlatformServerGroup,
  PlatformSessionsPage,
  PlatformTunnelClosed,
  PlatformTunnelGrant,
  PlatformMuseReadinessStartBody,
  PlatformOpenAIReadinessStartBody,
  PlatformReadinessKind,
  PlatformReadinessRun,
  PlatformReadinessRunReceipt,
  PlatformReadinessStartBody,
  PlatformConformanceCheck,
  PlatformConformanceReport,
  PlatformConformanceRun,
  PlatformConformanceRunReceipt,
  PlatformConformanceSuiteKind,
  PlatformServerRevision,
  PlatformServerRevisionDiff,
  PlatformServerRevisionSummary,
  PlatformCatalogServer,
  PlatformCatalogSourceStatus,
  PlatformDirectorySearchPage,
  PlatformRegistryServer,
  PlatformRegistryConnection,
  PlatformRegistryInstall,
} from "./types.js";

export const DEFAULT_PLATFORM_API_BASE_URL = MCPJAM_CLOUD_API_URL;

/**
 * Parse a request URL, tolerating a relative `baseUrl`.
 *
 * The default base and every Node caller pass an absolute origin, which
 * `new URL` parses on its own. Browser and Worker callers may instead pass a
 * same-origin prefix like `/api/v1` so the request rides the current origin's
 * session (see `mcpjam-inspector`'s directory-readiness client). That prefix is
 * not a valid URL by itself: `new URL("/api/v1/...")` throws "Failed to
 * construct 'URL': Invalid URL" and the call never reaches `fetch`. Resolving
 * against the document/worker origin fixes the relative case while leaving an
 * absolute spec untouched (a second `base` argument is ignored when the first
 * argument is already absolute).
 */
function resolvePlatformRequestUrl(spec: string): URL {
  const origin =
    typeof globalThis !== "undefined"
      ? (globalThis as { location?: { origin?: string } }).location?.origin
      : undefined;
  return origin ? new URL(spec, origin) : new URL(spec);
}

export interface PlatformApiClientOptions {
  /** API origin + version prefix. Defaults to the hosted production API. */
  baseUrl?: string;
  /**
   * Returns the bearer credential for each request: an `sk_` API key or a
   * WorkOS user JWT. Called per request so rotating/refreshing credentials
   * stay current.
   */
  getAuth: () => string | Promise<string>;
  /** Injectable fetch for tests and exotic runtimes. */
  fetch?: typeof fetch;
  /** Per-request timeout. */
  timeoutMs?: number;
  /**
   * Times a request the API refused with 429 and a short Retry-After is sent
   * again after that wait. Defaults to waiting within the request deadline
   * (at most two retries for subsecond delays). Set to 0 to disable retries.
   */
  rateLimitRetries?: number;
  /**
   * A token naming the calling PROGRAM, prefixed onto this client's own
   * `mcpjam-sdk/<version>` rather than replacing it — see
   * {@link DEFAULT_PLATFORM_USER_AGENT}. Omit it and the SDK still identifies
   * itself outside a browser.
   *
   * In a browser (a global `window` and `document`) neither the suffix nor the
   * default is added, and a value given here is sent as-is. Browsers disagree
   * on the header: Chromium silently drops a script-set `User-Agent`, but
   * Firefox sends it, because the Fetch spec no longer forbids it. A page
   * usually bundles the SDK from source, where the version is `unknown`, so a
   * default there would only log browser users as `mcpjam-sdk/unknown`.
   */
  userAgent?: string;
  /**
   * Extra headers sent on every request — for a deployment that sits behind an
   * edge authenticator (Cloudflare Access, a WAF, a corporate proxy) which
   * demands its own credential BEFORE the platform's bearer is ever seen.
   *
   * Applied FIRST, so the headers this client derives from its own contract
   * always win: `authorization` stays the credential `getAuth` resolved,
   * `idempotency-key` stays the retry key the caller passed, and
   * `content-type` stays what the body actually is. A caller cannot swap the
   * credential or the dedupe key through this door, whatever it passes.
   */
  extraHeaders?: Record<string, string>;
  /**
   * Which eval vocabulary this client speaks — the spelling of the eval
   * authoring fields on every request and response
   * (`docs/evals-vocabulary-consolidation.md`, "The wire").
   *
   * `1` (the default, and what an omitted option means) is byte-for-byte the
   * documented contract: `checks`, `repetitions`, the legacy floor `iterations`.
   * `2` sends `x-mcpjam-eval-vocabulary: 2` on EVERY request, under which a
   * case spells its rules `assertions`, its exact count `iterations` and the
   * legacy floor `legacyIterations`, and the eval responses come back in the
   * same spelling ({@link PlatformEvalCaseV2}, {@link PlatformEvalSuiteDetailV2}).
   *
   * OPT IN, never inferred: a deployment that predates the negotiation ignores
   * the header and answers in vocabulary 1, which a caller expecting 2 would
   * then misread. Read `getProjectCapabilities().vocabulary` first and send `2`
   * only when the deployment advertises it. The eval methods keep their
   * vocabulary-1 result types; a caller that opted in narrows.
   *
   * Applied after `extraHeaders`, like every header this client owns: an edge
   * credential must not be able to change which vocabulary a body is read in.
   */
  evalVocabulary?: 1 | 2;
  /**
   * Which spelling this client reads the public API's resource-noun VALUES in
   * (`docs/public-api-vocabulary-consolidation.md`).
   *
   * `1` (the default, and what an omitted option means) is byte-for-byte the
   * documented contract: a session's `sourceType` is `"scenario"`, a share's
   * `resourceType` is `"scenario"`, and a session's `parentRef.kind` is
   * `"scenario"` or `"journeyRun"`. `2` sends
   * `x-mcpjam-api-vocabulary: 2` on EVERY request, under which those read
   * `"study"`, `"study"`, and `"study"`/`"goalRun"` — the spellings the rest
   * of the API already uses.
   *
   * A VALUE is why this exists at all. Operation names, routes, types and
   * field names each moved behind a deprecated alias, because a caller reaches
   * them by a name it chose. `sourceType` is one field with one string in it,
   * and a client switching on `"scenario"` has no second name to fall back to.
   *
   * OPT IN, never inferred, for the same reason as the eval header: a
   * deployment that predates the negotiation ignores it and answers in
   * vocabulary 1, which a caller expecting 2 would then misread. Read
   * `getProjectCapabilities().apiVocabulary` first.
   *
   * Applied after `extraHeaders`, like every header this client owns.
   */
  apiVocabulary?: 1 | 2;
  /**
   * WHAT THIS PROCESS IS, declared on every eval-run launch this client makes.
   *
   * The platform stamps a run's `source` itself, and everything arriving over
   * the public API is `api` — a CLI run, a GitHub Actions job and an MCP
   * agent are indistinguishable there, because from the server's side all
   * three are API calls. Deriving the difference from `user-agent` was tried
   * and removed as forgeable. So the difference is declared, and stored beside
   * the stamp rather than inside it: a display label, never an authorization
   * input.
   *
   * SET ON THE CLIENT, not per call. The HOST PROCESS knows what it is; a run
   * request does not, and putting it on a run's arguments would expose it as a
   * settable field of the MCP `run_eval_suite` tool — letting the agent
   * whose run it is choose its own badge.
   *
   * `kind` is allowlisted to the three the server cannot see for itself.
   * Anything else is dropped at the API boundary rather than refused: a label
   * must never fail a launch.
   */
  launcher?: PlatformRunLauncherOption;
  /**
   * The CI job this process is running inside, declared on every eval-run
   * launch. Fills the run's CI columns and makes it resolvable by commit for
   * baseline comparison. Build it with `detectCiMetadata()`.
   */
  ci?: PlatformCiMetadataOption;
}

/** See {@link PlatformApiClientOptions.launcher}. */
export interface PlatformRunLauncherOption {
  kind: "cli" | "mcp" | "github_action";
  /** The launching program — `"mcpjam-cli"`, an MCP client's user-agent. */
  client?: string;
  version?: string;
}

/**
 * See {@link PlatformApiClientOptions.ci}.
 *
 * Deliberately the shape `detectCiMetadata` returns, GitHub's own spellings and
 * all: the platform maps `runId`→`pipelineId` and `job`→`jobId` at its header
 * boundary. One mapping, in one place, rather than every caller learning the
 * run row's vocabulary.
 *
 * ACCEPTED IS NOT SENT. `repository`, `pullRequestNumber` and `workflow` are
 * accepted because that is what the environment offers and a caller should not
 * have to strip them by hand. A run row has no column for any of the three, so
 * none of them reaches the wire — see the key list in `buildLaunchHeaders`.
 */
export interface PlatformCiMetadataOption {
  provider?: string;
  repository?: string;
  commitSha?: string;
  branch?: string;
  pullRequestNumber?: number;
  workflow?: string;
  job?: string;
  runUrl?: string;
  runId?: string;
  repositoryUrl?: string;
  prUrl?: string;
  branchUrl?: string;
  /** Accepted in the run row's own spelling too, when a caller has it. */
  pipelineId?: string;
  jobId?: string;
}

/**
 * The two headers, and why they are headers.
 *
 * Both `/v1` eval-run bodies reject unknown properties, so a new BODY field is
 * a 400 against any deployment that predates it — self-hosted installs and
 * staging included. An unknown header is ignored by every version of
 * everything, so the first SDK release to send these keeps working against
 * every server that has ever run.
 */
export const RUN_LAUNCH_HEADERS = {
  launcher: "x-mcpjam-launcher",
  ci: "x-mcpjam-ci",
} as const;

/**
 * The eval-vocabulary negotiation header, mirrored from the server's
 * `routes/v1/eval-vocabulary.ts`. Sent only when the client was constructed
 * with `evalVocabulary: 2`; absent means vocabulary 1, and a server that
 * predates the negotiation ignores it — see {@link PlatformApiClientOptions.evalVocabulary}.
 */
export const EVAL_VOCABULARY_HEADER = "x-mcpjam-eval-vocabulary";

/**
 * The resource-noun VALUE negotiation, `routes/v1/api-vocabulary.ts`.
 *
 * A SEPARATE header from the eval one, which is eval-scoped by name and moves
 * on its own schedule. Sent only when the client was constructed with
 * `apiVocabulary: 2`; absent means vocabulary 1, and a server that predates
 * the negotiation ignores it — see
 * {@link PlatformApiClientOptions.apiVocabulary}.
 */
export const API_VOCABULARY_HEADER = "x-mcpjam-api-vocabulary";

/** Host-config keys this SDK understands, so a `/v1` server can return them. */
export const HOST_CONFIG_FEATURES_HEADER = "x-mcpjam-host-config-features";
export const HOST_CONFIG_FEATURES = "model-visible-structured-content";

/**
 * `study` → `scenario`, the stored spelling, before a noun VALUE goes on the
 * wire.
 *
 * The share and session methods take either spelling, but the server accepts
 * `study` only under vocabulary 2 — vocabulary 1 deliberately refuses it (a
 * 404 on a share path, a 400 on a session filter). `scenario` is accepted
 * under both, so sending it works whichever vocabulary this client speaks.
 * Responses are unaffected: they follow the negotiated header.
 */
function storedNounValue(value: string): string {
  return value === "study" ? "scenario" : value;
}

/**
 * The API boundary's own caps, mirrored here.
 *
 * Not redundant with them. A header this client builds is assembled from
 * caller-supplied strings — an MCP client's `user-agent`, a CI provider's
 * branch name — and the request crosses proxies, gateways and CDNs before it
 * reaches the boundary that would drop an oversized value harmlessly. Those
 * intermediaries answer an outsized header with 431 or 400, and the launch
 * fails over a label. Trimming here keeps the failure cosmetic on the one side
 * we control.
 */
const MAX_LAUNCHER_HEADER_BYTES = 512;
const MAX_CI_HEADER_BYTES = 2048;
const MAX_LAUNCHER_FIELD_CHARS = 200;
const MAX_CI_FIELD_CHARS = 512;

function headerByteLength(value: string): number {
  return typeof TextEncoder === "function"
    ? new TextEncoder().encode(value).length
    : // Node without a global TextEncoder: every byte of a header is at worst
      // 4 for one JS char, and over-counting only drops a header early.
      value.length * 4;
}

/** The serialized header, or nothing when it would not fit. */
function withinHeaderCap(
  serialized: string,
  maxBytes: number
): string | undefined {
  return headerByteLength(serialized) <= maxBytes ? serialized : undefined;
}

/**
 * Serialize the declared launch context into its two headers, dropping
 * anything unusable.
 *
 * Drops rather than throws, at every step. This is a label on a run, and a
 * client that refused to construct because a version string was empty would
 * trade a real capability for a cosmetic one. The API boundary drops the same
 * values again for the same reason — belt and braces on a field whose worst
 * failure mode is a missing badge.
 */
function buildLaunchHeaders(
  options: PlatformApiClientOptions
): Record<string, string> | undefined {
  const headers: Record<string, string> = {};

  const kind = options.launcher?.kind;
  if (kind === "cli" || kind === "mcp" || kind === "github_action") {
    const client = trimmedOrUndefined(
      options.launcher?.client,
      MAX_LAUNCHER_FIELD_CHARS
    );
    const version = trimmedOrUndefined(
      options.launcher?.version,
      MAX_LAUNCHER_FIELD_CHARS
    );
    const serialized = withinHeaderCap(
      asciiJson({
        kind,
        ...(client ? { client } : {}),
        ...(version ? { version } : {}),
      }),
      MAX_LAUNCHER_HEADER_BYTES
    );
    if (serialized) headers[RUN_LAUNCH_HEADERS.launcher] = serialized;
  }

  if (options.ci) {
    // Serialized from a KNOWN key list rather than by spreading the object: a
    // detector that grows a field would otherwise start sending it into a
    // header with a size cap, and the first symptom would be the whole
    // envelope being dropped for being too long.
    //
    // The list is exactly what a run row can hold — its own six columns, plus
    // the two GitHub spellings (`runId`, `job`) the platform maps onto
    // `pipelineId` and `jobId` at its header boundary.
    //
    // `repository`, `pullRequestNumber` and `workflow` are absent ON PURPOSE,
    // not by oversight. `detectCiMetadata` returns all three because they are
    // what the environment offers, and the boundary is documented and tested
    // to drop all three: a run row has no column for any of them. Sending them
    // anyway would spend the header budget on fields nothing can read — and an
    // envelope over that cap is dropped WHOLE, so a dead field's only possible
    // effect is to cost a live one.
    const ci: Record<string, string> = {};
    for (const key of [
      "provider",
      "commitSha",
      "branch",
      "job",
      "jobId",
      "runUrl",
      "repositoryUrl",
      "prUrl",
      "branchUrl",
      "runId",
      "pipelineId",
    ] as const) {
      const value = trimmedOrUndefined(
        (options.ci as Record<string, unknown>)[key],
        MAX_CI_FIELD_CHARS
      );
      if (value) ci[key] = value;
    }
    if (Object.keys(ci).length > 0) {
      const serialized = withinHeaderCap(
        JSON.stringify(ci),
        MAX_CI_HEADER_BYTES
      );
      if (serialized) headers[RUN_LAUNCH_HEADERS.ci] = serialized;
    }
  }

  return Object.keys(headers).length > 0 ? headers : undefined;
}

function trimmedOrUndefined(
  value: unknown,
  maxChars?: number
): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return maxChars === undefined ? trimmed : trimmed.slice(0, maxChars);
}

/**
 * Lift the suite-file sync marker out of a write body and onto the query.
 *
 * `declaredSuiteId` says "this write IS the suite file syncing itself", which
 * is what lets a CI-owned suite be written at all. Callers pass it inside the
 * body object because that is where it reads naturally beside the fields it
 * accompanies; it must not GO there.
 *
 * Every one of these `/v1` bodies is `.strict()`, on this Inspector and on
 * every Inspector that predates the CI-owned lock, and a strict object refuses
 * an unknown key with a 400. This package is versioned independently of the
 * deployment it talks to — a user upgrades `@mcpjam/cli` without touching their
 * self-hosted Inspector — so a body field here would turn `eval run --file`
 * from "syncs, and the lock lets it through" into "400, every time" against
 * anything older. The same reasoning that puts the launcher in a header,
 * applied to the field that actually decides whether a write lands.
 *
 * A query parameter is read by deployments that know it and ignored by those
 * that do not, which is the right degradation: an Inspector with no lock has no
 * exception to make.
 */
function withFileSyncMarker(body: Record<string, unknown>): {
  body: Record<string, unknown>;
  query?: QueryParams;
} {
  const { declaredSuiteId, ...rest } = body;
  const marker =
    typeof declaredSuiteId === "string" ? declaredSuiteId.trim() : "";
  return marker.length > 0
    ? { body: rest, query: { declaredSuiteId: marker } }
    : { body };
}

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * The least a generation request that searches the product's docs waits:
 * the search adds time before the first model call, and a client that gives
 * up does not stop the calls it started. Longer client timeouts still win.
 */
const DOCS_SEARCH_GENERATION_TIMEOUT_MS = 200_000;

type QueryParams = Record<string, string | number | undefined>;

/**
 * The cursor-pagination query the v1 read routes take. `undefined` entries are
 * dropped by `request`, so a first page sends neither param.
 */
function pageQuery(params: { cursor?: string; limit?: number }): QueryParams {
  return { cursor: params.cursor, limit: params.limit };
}

function docsSearchWait(searchDocs: boolean | undefined) {
  return searchDocs === true
    ? { minTimeoutMs: DOCS_SEARCH_GENERATION_TIMEOUT_MS }
    : {};
}

type RequestOptions = {
  signal?: AbortSignal;
  /** Stable retry key forwarded to write routes. */
  idempotencyKey?: string;
};

type ServerScope = {
  projectId: string;
  serverId: string;
};

function serverRevisionsPath(scope: ServerScope): string {
  const { projectId, serverId } = scope;
  return `/projects/${encodeURIComponent(projectId)}/servers/${encodeURIComponent(serverId)}/revisions`;
}

/**
 * Minimal fetch-based client for the MCPJam Platform API. Runtime-agnostic
 * by construction (Workers/browser/Node): native fetch only, no Node
 * built-ins, no ambient environment reads — credentials and base URL are
 * injected. Tolerant reader: unknown response fields pass through untouched,
 * and empty success bodies (204) resolve to `undefined`.
 */
/**
 * The two fields a readiness start body shares, and nothing else.
 *
 * Undefined entries are dropped rather than serialized as `null`: the
 * endpoint's schema types both as optional, and an explicit `null` is a value
 * it rejects rather than an absence it ignores.
 */
function pickReadinessStartBody(params: {
  idempotencyKey?: string;
  includeLlmObservations?: boolean;
  lazyAuthProbe?: PlatformReadinessStartBody["lazyAuthProbe"];
  claimedFeatures?: string[];
}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (params.idempotencyKey !== undefined) {
    body.idempotencyKey = params.idempotencyKey;
  }
  if (params.includeLlmObservations !== undefined) {
    body.includeLlmObservations = params.includeLlmObservations;
  }
  // Picked field by field, like the start body itself: the endpoint's schema
  // is strict, and a wider object forwarded whole would turn a valid start
  // into a 400.
  if (params.lazyAuthProbe !== undefined) {
    const probe = params.lazyAuthProbe;
    body.lazyAuthProbe = {
      enabled: probe.enabled,
      ...(probe.toolName !== undefined ? { toolName: probe.toolName } : {}),
      ...(probe.publicToolName !== undefined
        ? { publicToolName: probe.publicToolName }
        : {}),
    };
  }
  if (params.claimedFeatures !== undefined) {
    body.claimedFeatures = [...params.claimedFeatures];
  }
  return body;
}

/**
 * Strip every trailing `/` from a base URL.
 *
 * `replace(/\/+$/, "")` is the shorter spelling and what the rest of the SDK
 * uses, but CodeQL rates it `js/polynomial-redos` (high): on input shaped like
 * `"a" + "/".repeat(n) + "b"` the engine retries `\/+$` from each position, so
 * the match is O(n²) in the length of a caller-supplied `baseUrl`. Not a
 * practical attack here — the caller owns the string — but this is the one
 * occurrence CodeQL surfaces on a PR that edits this file, and a linear scan
 * costs nothing.
 *
 * Behaviour is identical to the regex: every trailing slash removed, nothing
 * else touched, `"/"`-only input collapsing to `""`.
 */
function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
}

/**
 * What this client calls itself when the caller says nothing.
 *
 * It used to say nothing at all, which is why the question "who is on the SDK,
 * and on which version?" has no answer in the request logs: the header was set
 * only when a caller supplied one, and most callers do not. That absence is not
 * a gap in the telemetry — Axiom carries every request — it is a field nobody
 * populated, and the cost of it is that decisions about this surface get argued
 * from reasoning rather than settled from data.
 *
 * A caller's own token is PREFIXED rather than replaced, so `mcpjam-cli/5.7.1
 * mcpjam-sdk/8.7.1` says both which program is calling and which SDK it links.
 * Losing the second was the whole problem; losing the first would trade one
 * blind spot for another.
 *
 * NOT an identity claim, and nothing may treat it as one. A user-agent is
 * caller-supplied text, this repository already removed UA-derived attribution
 * once for exactly that reason, and re-introducing it as a log field is only
 * safe while it stays a log field.
 */
export const DEFAULT_PLATFORM_USER_AGENT = `mcpjam-sdk/${readSdkVersion()}`;

/**
 * Whether this client is running in a browser page, where the default
 * user-agent must not be sent (see {@link PlatformApiClientOptions.userAgent}).
 *
 * Keyed on `window` AND `document`, never on `navigator`: Node 21+, Deno, Bun
 * and Cloudflare Workers all define `navigator` (in Workers its `userAgent` is
 * `"Cloudflare-Workers"`), and none of them has a `document`. Requiring both
 * also keeps Deno 1.x, which defined `window` but no `document`, on the
 * server side.
 */
function isBrowserPage(): boolean {
  const scope = globalThis as { window?: unknown; document?: unknown };
  return scope.window !== undefined && scope.document !== undefined;
}

function personaAccountsPath(params: EvalPersonaAccountScope) {
  const { projectId, suiteId, environmentId, personaId } = params;
  return `/projects/${encodeURIComponent(projectId)}/eval-suites/${encodeURIComponent(suiteId)}/environments/${encodeURIComponent(environmentId)}/personas/${encodeURIComponent(personaId)}/accounts`;
}

function evalJourneyPinPath(params: {
  projectId: string;
  suiteId: string;
  caseId: string;
}) {
  return `/projects/${encodeURIComponent(params.projectId)}/eval-suites/${encodeURIComponent(params.suiteId)}/cases/${encodeURIComponent(params.caseId)}/journey`;
}

export class PlatformApiClient extends ReportClient {
  private readonly baseUrl: string;
  private readonly getAuth: () => string | Promise<string>;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly rateLimitRetries?: number;
  private readonly userAgent?: string;
  private readonly extraHeaders?: Record<string, string>;
  /**
   * The declared-origin headers, serialized ONCE at construction.
   *
   * Once, because they cannot change over the client's life — the host process
   * is what it is — and because serializing per request would put a
   * `JSON.stringify` on the hot path of every read call that will never send
   * them.
   */
  private readonly launchHeaders?: Record<string, string>;
  /** `x-mcpjam-client`, from the same launcher, for every request. */
  private readonly clientHeaders?: Record<string, string>;
  /** The vocabulary every request declares; `1` sends no header. */
  private readonly evalVocabulary: 1 | 2;
  /** The noun-value vocabulary every request declares; `1` sends no header. */
  private readonly apiVocabulary: 1 | 2;
  /**
   * The options this client was built from, kept so {@link withEvalVocabulary}
   * can derive a sibling that differs in exactly one thing. Never mutated.
   */
  private readonly constructorOptions: PlatformApiClientOptions;

  constructor(options: PlatformApiClientOptions) {
    super();
    this.constructorOptions = options;
    this.evalVocabulary = options.evalVocabulary ?? 1;
    this.apiVocabulary = options.apiVocabulary ?? 1;
    this.baseUrl = stripTrailingSlashes(
      options.baseUrl ?? DEFAULT_PLATFORM_API_BASE_URL
    );
    this.getAuth = options.getAuth;
    // Native fetch must run with `this` bound to the global scope. Storing the
    // bare reference and calling it as `this.fetchFn(...)` rebinds `this` to the
    // client instance, which throws "Illegal invocation" in Workers/browsers.
    this.fetchFn = options.fetch ?? fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const retries = options.rateLimitRetries;
    if (retries !== undefined) {
      if (!Number.isFinite(retries)) {
        throw new RangeError(
          "rateLimitRetries must be a finite number; 0 turns retries off."
        );
      }
      this.rateLimitRetries = Math.max(0, Math.floor(retries));
    }
    this.userAgent = isBrowserPage()
      ? options.userAgent
      : options.userAgent
        ? `${options.userAgent} ${DEFAULT_PLATFORM_USER_AGENT}`
        : DEFAULT_PLATFORM_USER_AGENT;
    this.launchHeaders = buildLaunchHeaders(options);
    this.clientHeaders = clientDeclarationHeaders(
      this.launchHeaders?.[RUN_LAUNCH_HEADERS.launcher]
    );
    // Lower-cased at construction so `request` cannot end up with two spellings
    // of one header — HTTP names are case-insensitive, but a plain object's
    // keys are not, and `{Authorization, authorization}` would send both.
    this.extraHeaders = options.extraHeaders
      ? Object.fromEntries(
          Object.entries(options.extraHeaders).map(([name, value]) => [
            name.toLowerCase(),
            value,
          ])
        )
      : undefined;
  }

  /**
   * A client identical to this one except for the vocabulary it speaks.
   *
   * The negotiation is per deployment, and a caller only learns which
   * vocabulary a deployment understands by asking it (`getProjectCapabilities`)
   * — with a client it already holds. This is the step from "asked" to
   * "speaks": same credential, same base URL, same launch declaration, one
   * header more. The original client is untouched; the CLI keeps it for the
   * operations that still speak vocabulary 1.
   */
  withEvalVocabulary(vocabulary: 1 | 2): PlatformApiClient {
    if (vocabulary === this.evalVocabulary) return this;
    return new PlatformApiClient({
      ...this.constructorOptions,
      evalVocabulary: vocabulary,
    });
  }

  /**
   * The same step for the resource-noun values.
   *
   * Separate from {@link withEvalVocabulary} because the two negotiations are
   * separate: a caller may speak vocabulary 2 for eval authoring and 1 for the
   * nouns, or the reverse, and a deployment may advertise one without the
   * other. Chaining both is `.withEvalVocabulary(2).withApiVocabulary(2)`.
   */
  withApiVocabulary(vocabulary: 1 | 2): PlatformApiClient {
    if (vocabulary === this.apiVocabulary) return this;
    return new PlatformApiClient({
      ...this.constructorOptions,
      apiVocabulary: vocabulary,
    });
  }

  /** Coding-agent browser entry point; command outcomes are returned in-band. */
  browserSession(
    operation:
      | "session"
      | "sessions"
      | "command"
      | "trace"
      | "note"
      | "artifact"
      | "close",
    body: Record<string, unknown>,
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `/browser-sessions/${operation}`,
      { body },
      options
    );
  }

  /**
   * `POST /feedback` — send the MCPJam team a report about MCPJam itself: a
   * bug, a missing capability, something confusing.
   *
   * THE TEXT GOES TO THE MCPJAM TEAM, outside the caller's organization, and
   * is kept for 180 days. A resolved promise means the report is STORED;
   * `duplicate: true` means an identical report from the caller already was.
   * Requires a signed-in account (a guest token is refused with 401).
   *
   * IDEMPOTENT ON `options.idempotencyKey`, which the route validates strictly:
   * a replay returns the original receipt, the same key with different content
   * is a 409, and an empty or over-long key is a 400 rather than ignored.
   */
  sendFeedback(
    params: { body: PlatformFeedbackRequest },
    options?: RequestOptions
  ): Promise<PlatformFeedbackReceipt> {
    return this.request(
      "POST",
      "/feedback",
      { body: params.body, declareLaunch: true },
      options
    );
  }

  getMe(options?: RequestOptions): Promise<PlatformMe> {
    return this.request("GET", "/me", {}, options);
  }

  listModels(options?: RequestOptions): Promise<PlatformPage<PlatformModel>> {
    return this.request("GET", "/models", {}, options);
  }

  listOrganizations(
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformOrganization>> {
    return this.request("GET", "/organizations", {}, options);
  }

  /**
   * The gated features on for the caller, per organization. Surfaces read it
   * to hide what the caller can't use; the backend still refuses each call
   * on its own. See `featureAvailabilityFromReport`.
   */
  getMyFeatures(options?: RequestOptions): Promise<PlatformFeatureReport> {
    return this.request("GET", "/me/features", {}, options);
  }

  listHeldConnectors(
    { projectId }: { projectId: string },
    options?: RequestOptions
  ): Promise<HeldConnectorList> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/held-connectors`,
      {},
      options
    );
  }

  settleHeldSend(
    { projectId, body }: { projectId: string; body: SettleHeldSendBody },
    options?: RequestOptions
  ): Promise<HeldSendResult> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/held-connectors/settle`,
      { body },
      options
    );
  }

  listProjects(
    params: { organizationId?: string } = {},
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformProject>> {
    return this.request(
      "GET",
      "/projects",
      { query: { organizationId: params.organizationId } },
      options
    );
  }

  createProject(
    params: { body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformProject> {
    return this.request("POST", "/projects", { body: params.body }, options);
  }

  updateProject(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformProject> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(params.projectId)}`,
      { body: params.body },
      options
    );
  }

  deleteProject(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<{ id: string; deleted: boolean }> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(params.projectId)}`,
      {},
      options
    );
  }

  // ── Registry (directory + curated cards) ─────────────────────────────────

  searchRegistryDirectory(
    params: {
      q?: string;
      source?: string;
      rowType?: string;
      endpointKind?: string;
      verifiedTier?: string;
      connectableOnly?: boolean;
      cursor?: string;
      limit?: number;
    } = {},
    options?: RequestOptions
  ): Promise<PlatformDirectorySearchPage> {
    return this.request(
      "GET",
      "/registry/directory-servers",
      {
        query: {
          q: params.q,
          source: params.source,
          rowType: params.rowType,
          endpointKind: params.endpointKind,
          verifiedTier: params.verifiedTier,
          connectableOnly:
            params.connectableOnly === undefined
              ? undefined
              : params.connectableOnly
                ? "true"
                : "false",
          ...pageQuery({ cursor: params.cursor, limit: params.limit }),
        },
      },
      options
    );
  }

  getRegistryDirectoryServer(
    params: { catalogServerId: string } | { name: string; source?: string },
    options?: RequestOptions
  ): Promise<PlatformCatalogServer> {
    if ("catalogServerId" in params) {
      return this.request(
        "GET",
        `/registry/directory-servers/${encodeURIComponent(
          params.catalogServerId
        )}`,
        {},
        options
      );
    }
    return this.request(
      "GET",
      `/registry/directory-servers/${encodeURIComponent(params.name)}`,
      { query: { source: params.source } },
      options
    );
  }

  listRegistryDirectorySources(
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformCatalogSourceStatus>> {
    return this.request("GET", "/registry/directory-sources", {}, options);
  }

  listRegistryServers(
    params: { projectId: string; scope?: "global" | "organization" | "all" },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformRegistryServer>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/registry/servers`,
      { query: { scope: params.scope } },
      options
    );
  }

  listRegistryConnections(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformRegistryConnection>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/registry/connections`,
      {},
      options
    );
  }

  installRegistryDirectoryServer(
    params: {
      projectId: string;
      catalogServerId: string;
      endpointUrl?: string;
      expectedContentHash?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformRegistryInstall> {
    // Explicit picks, not a rest spread — see `startClaudeReadinessRun`. The
    // route's body schema forbids additional properties.
    const { projectId, catalogServerId, endpointUrl, expectedContentHash } =
      params;
    const body: Record<string, unknown> = { catalogServerId };
    if (endpointUrl !== undefined) body.endpointUrl = endpointUrl;
    if (expectedContentHash !== undefined) {
      body.expectedContentHash = expectedContentHash;
    }
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/registry/directory-installs`,
      { body },
      options
    );
  }

  installRegistryServer(
    params: {
      projectId: string;
      registryServerId: string;
      expectedUpdatedAt?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformRegistryInstall> {
    const { projectId, registryServerId, expectedUpdatedAt } = params;
    const body: Record<string, unknown> = { registryServerId };
    if (expectedUpdatedAt !== undefined) {
      body.expectedUpdatedAt = expectedUpdatedAt;
    }
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/registry/installs`,
      { body },
      options
    );
  }

  uninstallRegistryServer(
    params: { projectId: string; registryServerId: string },
    options?: RequestOptions
  ): Promise<{ deleted?: boolean }> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/registry/installs/${encodeURIComponent(params.registryServerId)}`,
      {},
      options
    );
  }

  // ── Server connections ───────────────────────────────────────────────────
  //
  // The handoff-first flow: creating a request may answer with a `handoffUrl`
  // the user must open, rather than with a finished connection. Callers poll
  // `getServerConnection` until the status is terminal.

  /**
   * Start connecting an MCP server URL to a project.
   *
   * The response is the ONLY place a `handoffUrl` ever appears — the raw token
   * behind it is minted once and never stored, so it cannot be re-fetched.
   * Treat it as a private, single-person capability.
   */
  createServerConnection(
    params: { body: PlatformServerConnectionCreateBody },
    options?: RequestOptions
  ): Promise<PlatformServerConnection> {
    return this.request(
      "POST",
      "/server-connections",
      { body: params.body },
      options
    );
  }

  /** Poll one request. Safe to call on a short interval: this path is metered
   * on its own poll budget rather than the shared per-caller one, so polling
   * responsively does not spend the budget your other calls need. A 429 here
   * means the interval itself is too fast — honour `Retry-After`. */
  getServerConnection(
    params: { connectionRequestId: string },
    options?: RequestOptions
  ): Promise<PlatformServerConnection> {
    return this.request(
      "GET",
      `/server-connections/${encodeURIComponent(params.connectionRequestId)}`,
      {},
      options
    );
  }

  cancelServerConnection(
    params: { connectionRequestId: string },
    options?: RequestOptions
  ): Promise<PlatformServerConnection> {
    return this.request(
      "POST",
      `/server-connections/${encodeURIComponent(
        params.connectionRequestId
      )}/cancel`,
      {},
      options
    );
  }

  /**
   * Ask for another validation attempt now instead of waiting out the backoff.
   *
   * Does not revive a terminal request: after `failed`, `expired`, or
   * `cancelled`, the way forward is a new request.
   */
  retryServerConnectionValidation(
    params: { connectionRequestId: string },
    options?: RequestOptions
  ): Promise<PlatformServerConnection> {
    return this.request(
      "POST",
      `/server-connections/${encodeURIComponent(
        params.connectionRequestId
      )}/retry-validation`,
      {},
      options
    );
  }

  listProjectServers(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformProjectServer>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/servers`,
      {},
      options
    );
  }

  listServerGroups(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformServerGroup>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/server-groups`,
      {},
      options
    );
  }

  createServerGroup(
    params: {
      projectId: string;
      body: { name: string; description?: string; serverIds: string[] };
    },
    options?: RequestOptions
  ): Promise<PlatformServerGroup> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/server-groups`,
      { body: params.body },
      options
    );
  }

  createProjectServer(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformProjectServer> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/servers`,
      { body: params.body },
      options
    );
  }

  getProjectServer(
    params: { projectId: string; serverId: string },
    options?: RequestOptions
  ): Promise<PlatformProjectServer> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/servers/${encodeURIComponent(params.serverId)}`,
      {},
      options
    );
  }

  updateProjectServer(
    params: {
      projectId: string;
      serverId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformProjectServer> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/servers/${encodeURIComponent(params.serverId)}`,
      { body: params.body },
      options
    );
  }

  deleteProjectServer(
    params: { projectId: string; serverId: string },
    options?: RequestOptions
  ): Promise<{ id: string; deleted: boolean }> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/servers/${encodeURIComponent(params.serverId)}`,
      { body: {} },
      options
    );
  }

  listEvalSuites(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalSuite>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/eval-suites`,
      {},
      options
    );
  }

  listChatSessions(
    params: {
      projectId?: string;
      status?: string;
      limit?: number;
      before?: string;
    } = {},
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformChatSession>> {
    return this.request(
      "GET",
      "/chat-sessions",
      {
        query: {
          projectId: params.projectId,
          status: params.status,
          limit: params.limit,
          before: params.before,
        },
      },
      options
    );
  }

  /**
   * Send ONE message to a project's MCP servers and get the model's reply plus
   * the telemetry a participant in the conversation could not see: which tools
   * were called, with what arguments, what came back, and what it cost.
   *
   * Omit `sessionId` to start a session; pass the one this returns to
   * continue it. The PINNED configuration is `modelId`, `environmentId`,
   * `serverIds`, `systemPrompt`, `temperature` and `toolMode`: those pin on the
   * FIRST turn, and a continuation that resends any of them is refused rather
   * than silently repinning. `hostId` is NOT among them — it is per-turn, and a
   * continuation is expected to resend it (see below), as are the other
   * per-turn fields (`allowedTools`, `allowedServerIds`, `maxToolCalls`,
   * `maxSteps`).
   *
   * `idempotencyKey` is REQUIRED and must be stable for the triggering intent,
   * NOT freshly minted per HTTP attempt. This call spends model credits, and a
   * per-attempt key deduplicates nothing: a timeout-and-retry would run and
   * bill the turn twice. With a stable key, a retry replays the completed
   * turn instead.
   *
   * `hostId` names the saved host (client) the turn executes as, which is what
   * decides between MCPJam's emulated engine and a real agent harness. It is
   * PER-TURN, not pinned: re-send it on every turn — a continuation of a
   * session that named only a host is REFUSED without it, rather than run on
   * the other engine. The response's `engine` field always names what ran.
   */
  chatSessionBrowser<Op extends PlatformSessionBrowserOperation>(
    sessionId: string,
    op: Op,
    body: PlatformSessionBrowserBodies[Op],
    options?: RequestOptions
  ): Promise<PlatformSessionBrowserResults[Op]> {
    return this.request(
      "POST",
      `/chat-sessions/${encodeURIComponent(sessionId)}/browser/${op}`,
      { body },
      options
    );
  }
  createChatSessionBrowser(
    body: {
      projectId: string;
      policy: PlatformBrowserToolPolicy;
      profileId?: string;
      idempotencyKey: string;
    },
    options?: RequestOptions
  ): Promise<PlatformSessionBrowserOpened> {
    return this.request("POST", "/chat-sessions/browser", { body }, options);
  }
  getChatTurnApprovals(
    turnId: string,
    options?: RequestOptions
  ): Promise<PlatformChatApprovalState> {
    return this.request(
      "GET",
      `/chat-sessions/turns/${encodeURIComponent(turnId)}/approvals`,
      {},
      options
    );
  }

  respondToChatTurnApproval(
    turnId: string,
    decision: ChatApprovalDecision,
    options?: RequestOptions
  ): Promise<
    PlatformChatTurn | PlatformChatApprovalState | PlatformChatTurnInputState
  > {
    return this.request(
      "POST",
      `/chat-sessions/turns/${encodeURIComponent(turnId)}/approvals`,
      { body: decision },
      options
    );
  }

  getChatTurnInputs(
    turnId: string,
    options?: RequestOptions
  ): Promise<PlatformChatTurnInputState> {
    return this.request(
      "GET",
      `/chat-sessions/turns/${encodeURIComponent(turnId)}/inputs`,
      {},
      options
    );
  }

  respondToChatTurnInput(
    turnId: string,
    input: ChatTurnInputResponse,
    options?: RequestOptions
  ): Promise<
    PlatformChatTurn | PlatformChatTurnInputState | PlatformChatApprovalState
  > {
    return this.request(
      "POST",
      `/chat-sessions/turns/${encodeURIComponent(turnId)}/inputs`,
      { body: input },
      options
    );
  }

  sendChatMessage(
    params: ChatMessageInput & { interactionMode: "durable" },
    options?: RequestOptions
  ): Promise<
    PlatformChatTurn | PlatformChatApprovalState | PlatformChatTurnInputState
  >;
  sendChatMessage(
    params: ChatMessageInput,
    options?: RequestOptions
  ): Promise<PlatformChatTurn>;
  sendChatMessage(
    params: ChatMessageInput & { interactionMode?: "durable" },
    options?: RequestOptions
  ): Promise<
    PlatformChatTurn | PlatformChatApprovalState | PlatformChatTurnInputState
  > {
    // Built field by field rather than forwarded wholesale. The route's body
    // schema is STRICT, so any extra key a caller happens to carry on its own
    // params object would turn a valid request into a 400 — and forwarding an
    // unknown key is exactly how a client starts depending on a field the
    // contract never promised.
    return this.request(
      "POST",
      "/chat-sessions/messages",
      {
        body: {
          ...(params.interactionMode
            ? { interactionMode: params.interactionMode }
            : {}),
          idempotencyKey: params.idempotencyKey,
          message: params.message,
          ...(params.browser !== undefined ? { browser: params.browser } : {}),
          ...(params.projectId !== undefined
            ? { projectId: params.projectId }
            : {}),
          ...(params.sessionId !== undefined
            ? { sessionId: params.sessionId }
            : {}),
          ...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
          ...(params.hostId !== undefined ? { hostId: params.hostId } : {}),
          ...(params.environmentId !== undefined
            ? { environmentId: params.environmentId }
            : {}),
          ...(params.serverIds !== undefined
            ? { serverIds: params.serverIds }
            : {}),
          ...(params.systemPrompt !== undefined
            ? { systemPrompt: params.systemPrompt }
            : {}),
          ...(params.temperature !== undefined
            ? { temperature: params.temperature }
            : {}),
          ...(params.reasoningEffort !== undefined
            ? { reasoningEffort: params.reasoningEffort }
            : {}),
          ...(params.maxSteps !== undefined
            ? { maxSteps: params.maxSteps }
            : {}),
          ...(params.toolMode !== undefined
            ? { toolMode: params.toolMode }
            : {}),
          ...(params.allowedServerIds !== undefined
            ? { allowedServerIds: params.allowedServerIds }
            : {}),
          ...(params.allowedTools !== undefined
            ? { allowedTools: params.allowedTools }
            : {}),
          ...(params.maxToolCalls !== undefined
            ? { maxToolCalls: params.maxToolCalls }
            : {}),
        },
      },
      options
    );
  }

  /**
   * Session metadata plus a bounded window of raw transcript messages.
   *
   * The companion to {@link getChatSessionTrace}: spans reference messages by
   * absolute index, so resolving a span to the payload that produced it needs
   * both reads.
   */
  getChatSession(
    params: {
      sessionId: string;
      projectId?: string;
      afterMessageIndex?: number;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformChatSessionDetail> {
    return this.request(
      "GET",
      `/chat-sessions/${encodeURIComponent(params.sessionId)}`,
      {
        query: {
          projectId: params.projectId,
          afterMessageIndex: params.afterMessageIndex,
          limit: params.limit,
        },
      },
      options
    );
  }

  /**
   * Per-turn execution spans: tool latency, token usage, message indices.
   *
   * INCREMENTAL BY DEFAULT — returns the LATEST turn, not the whole session.
   * Reach older turns with `turnId` or `afterPromptIndex`, and use
   * `includeSpans: false` for cheap summaries when deciding which turn to pull.
   */
  getChatSessionTrace(
    params: {
      sessionId: string;
      projectId?: string;
      turnId?: string;
      afterPromptIndex?: number;
      limit?: number;
      includeSpans?: boolean;
      includeAppRecording?: boolean;
      openingToolCallId?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformChatSessionTrace> {
    return this.request(
      "GET",
      `/chat-sessions/${encodeURIComponent(params.sessionId)}/trace`,
      {
        query: {
          projectId: params.projectId,
          turnId: params.turnId,
          afterPromptIndex: params.afterPromptIndex,
          limit: params.limit,
          includeAppRecording:
            params.includeAppRecording === true ? "true" : undefined,
          openingToolCallId: params.openingToolCallId,
          // Serialized explicitly: the query builder takes string|number, and
          // `false` is the value that MATTERS here (it selects the cheap
          // summary), so it must not be dropped as falsy.
          includeSpans:
            params.includeSpans === undefined
              ? undefined
              : String(params.includeSpans),
        },
      },
      options
    );
  }

  /**
   * The unified, cross-surface sessions feed for one project.
   *
   * `q` is optional HERE (omitted = the recency feed) even though the
   * `search_sessions` operation requires it: a client method is the general
   * transport, and list-mode is a legitimate use of the endpoint. The
   * operation narrows that on purpose — an agent asking for "the sessions"
   * unfiltered is almost never what its user meant.
   *
   * `sourceTypes` is CSV-joined because the endpoint takes a repeated-value
   * `sourceType` param as one comma-separated string; an empty array is sent
   * as nothing at all rather than as `sourceType=`, which the backend would
   * reject.
   *
   * `cursor` passes through unrenamed — it is an opaque Convex cursor, so echo
   * back exactly what the previous page returned and never construct one.
   */
  listSessions(
    params: {
      projectId: string;
      q?: string;
      scope?: "titles" | "transcripts";
      sourceTypes?: string[];
      status?: string;
      limit?: number;
      cursor?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformSessionsPage> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/sessions`,
      {
        query: {
          q: params.q,
          scope: params.scope,
          sourceType: params.sourceTypes?.length
            ? params.sourceTypes.map(storedNounValue).join(",")
            : undefined,
          status: params.status,
          limit: params.limit,
          cursor: params.cursor,
        },
      },
      options
    );
  }

  /** @deprecated Use {@link listStudies}. Calls the deprecated `/scenarios` alias. */
  listScenarios(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformScenarioSummary>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/scenarios`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link getStudy}, which also returns the environment id and
   * the insights envelope. Calls the deprecated `/scenarios/{id}` alias, which
   * carries neither.
   */
  getScenario(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<PlatformScenarioDetail> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/scenarios/${encodeURIComponent(params.scenarioId)}`,
      {},
      options
    );
  }

  // ── Clients ──────────────────────────────────────────────────────────
  //
  // A **Client** is the product noun. The `listHosts`…`deleteHost` methods
  // below these are DEPRECATED compatibility delegates: they keep calling the
  // `/hosts` alias and keep returning its `PlatformHost*` shapes, so existing
  // callers are unaffected. They are not thin wrappers over the client methods
  // — the two surfaces return different fields.

  listClients(
    params: { projectId: string; includePrivateBacking?: boolean },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformClient>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/clients`,
      {
        query: params.includePrivateBacking
          ? { includePrivateBacking: "true" }
          : undefined,
      },
      options
    );
  }

  /**
   * `GET /projects/{p}/clients/{client}` — `client` is a NAME or an ID.
   *
   * Name resolution happens server-side, where one implementation owns the
   * eligibility and ambiguity rules. A client-side list-and-scan would be a
   * second answer to "is this name ambiguous?", and would also have to
   * re-implement the private-backing filter to avoid resolving a name the
   * server would not.
   */
  getClient(
    params: {
      projectId: string;
      client: string;
      includePrivateBacking?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformClientDetail> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/clients/${encodeURIComponent(params.client)}`,
      {
        query: params.includePrivateBacking
          ? { includePrivateBacking: "true" }
          : undefined,
      },
      options
    );
  }

  /**
   * `POST /projects/{p}/clients` — create a client either from a built-in
   * template (`{ name, template, theme? }`) or from a full config
   * (`{ name, config }`). Returns the created client detail.
   */
  createClient(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformClientDetail> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/clients`,
      { body: params.body },
      options
    );
  }

  /**
   * `PATCH /projects/{p}/clients/{client}` — rename and/or edit the config.
   *
   * The body carries the compare-and-set tokens the canonical route requires
   * (`expectedConfigId` for a config edit, `expectedName` for a rename); a
   * stale one comes back as a 409 whose `details` names the current value.
   */
  updateClient(
    params: {
      projectId: string;
      client: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformClientDetail> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/clients/${encodeURIComponent(params.client)}`,
      { body: params.body },
      options
    );
  }

  setClientServers(
    params: {
      projectId: string;
      client: string;
      serverIds: string[];
      optionalServerIds?: string[];
      expectedConfigId: string;
      expectedImpact?: PlatformClientImpact;
    },
    options?: RequestOptions
  ): Promise<PlatformClientDetail> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/clients/${encodeURIComponent(params.client)}/servers`,
      {
        body: {
          serverIds: params.serverIds,
          ...(params.optionalServerIds
            ? { optionalServerIds: params.optionalServerIds }
            : {}),
          expectedConfigId: params.expectedConfigId,
          ...(params.expectedImpact
            ? { expectedImpact: params.expectedImpact }
            : {}),
        },
      },
      options
    );
  }

  duplicateClient(
    params: { projectId: string; client: string; name?: string },
    options?: RequestOptions
  ): Promise<PlatformClientDetail> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/clients/${encodeURIComponent(params.client)}/duplicate`,
      { body: params.name === undefined ? {} : { name: params.name } },
      options
    );
  }

  deleteClient(
    params: {
      projectId: string;
      client: string;
      body?: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformClientDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/clients/${encodeURIComponent(params.client)}`,
      { body: params.body ?? {} },
      options
    );
  }

  // ── Hosts (deprecated compatibility surface) ─────────────────────────

  /** @deprecated Use {@link listClients}. Calls the deprecated `/hosts` alias. */
  listHosts(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformHost>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/hosts`,
      {},
      options
    );
  }

  /** @deprecated Use {@link getClient}. Calls the deprecated `/hosts` alias. */
  getHost(
    params: { projectId: string; hostId: string },
    options?: RequestOptions
  ): Promise<PlatformHostDetail> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/hosts/${encodeURIComponent(params.hostId)}`,
      {},
      options
    );
  }

  /**
   * `POST /projects/{p}/hosts` — create a host either from a built-in template
   * (`{ name, template, theme? }`) or from a full host config
   * (`{ name, config }`). Returns the created host detail.
   *
   * @deprecated Use {@link createClient}. Calls the deprecated `/hosts` alias.
   */
  createHost(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformHostDetail> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/hosts`,
      { body: params.body },
      options
    );
  }

  /** @deprecated Use {@link updateClient}. Calls the deprecated `/hosts` alias. */
  updateHost(
    params: {
      projectId: string;
      hostId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformHostDetail> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/hosts/${encodeURIComponent(params.hostId)}`,
      { body: params.body },
      options
    );
  }

  /** @deprecated Use {@link setClientServers}. Calls the deprecated `/hosts` alias. */
  setHostServers(
    params: {
      projectId: string;
      hostId: string;
      serverIds: string[];
      optionalServerIds?: string[];
    },
    options?: RequestOptions
  ): Promise<{ hostId: string; hostConfigId: string }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/hosts/${encodeURIComponent(params.hostId)}/servers`,
      {
        body: {
          serverIds: params.serverIds,
          ...(params.optionalServerIds
            ? { optionalServerIds: params.optionalServerIds }
            : {}),
        },
      },
      options
    );
  }

  /** @deprecated Use {@link duplicateClient}. Calls the deprecated `/hosts` alias. */
  duplicateHost(
    params: { projectId: string; hostId: string; name?: string },
    options?: RequestOptions
  ): Promise<PlatformHostDetail> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/hosts/${encodeURIComponent(params.hostId)}/duplicate`,
      { body: params.name === undefined ? {} : { name: params.name } },
      options
    );
  }

  /** @deprecated Use {@link deleteClient}. Calls the deprecated `/hosts` alias. */
  deleteHost(
    params: {
      projectId: string;
      hostId: string;
      body?: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformHostDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/hosts/${encodeURIComponent(params.hostId)}`,
      { body: params.body ?? {} },
      options
    );
  }

  // ── Project Environments ─────────────────────────────────────────────
  //
  // Named execution bundles (host + optional server group + optional pinned
  // skills/plugins) that eval suites and journeys run against. Distinct from
  // the sandbox images below.
  //
  // Reads need project membership; every write needs project ADMIN. All
  // mutations take the `expectedRevision` you last read — a stale value is a
  // 409 CONFLICT, never a silent overwrite.

  listEnvironments(
    params: { projectId: string; includeArchived?: boolean },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEnvironment>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/environments`,
      {
        query: params.includeArchived ? { includeArchived: "true" } : undefined,
      },
      options
    );
  }

  /**
   * What this deployment's environment surface supports.
   *
   * CALL THIS BEFORE SENDING `modelId`. The SDK ships independently of the
   * backend, and a field an older deployment does not know is a hard validator
   * error there rather than a silently ignored one. A deployment too old to
   * answer reports `false` for everything, which is the correct assumption.
   */
  getEnvironmentCapabilities(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformEnvironmentCapabilities> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/capabilities`,
      {},
      options
    );
  }

  getEnvironment(
    params: { projectId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}`,
      {},
      options
    );
  }

  /**
   * The launch preview: the host config, closed server set, and pinned plugin
   * versions this environment resolves to right now. A resolvable-today
   * failure (a disabled pinned plugin, an empty server set) is a 409 whose
   * `details.code` carries the specific `ENV_*` reason.
   */
  resolveEnvironment(
    params: { projectId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<PlatformEnvironmentResolved> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/resolve`,
      {},
      options
    );
  }

  createEnvironment(
    params: { projectId: string; body: PlatformEnvironmentCreateBody },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/environments`,
      { body: params.body },
      options
    );
  }

  /**
   * `POST /projects/{p}/environments/ensure-adhoc` — GET-OR-CREATE an UNNAMED,
   * content-addressed environment for a composed stack.
   *
   * Distinct from `createEnvironment`, which mints a NAMED row that lands in
   * the project's environment list forever. A composed stack is a throwaway:
   * the caller wants to run this exact combination, not to add a permanent
   * entry someone else has to reason about.
   *
   * Deduped server-side by a fingerprint of the stack, so the same stack
   * always returns the same environment (`created: false` after the first
   * call) and a retried launch converges instead of accumulating rows.
   */
  ensureAdhocEnvironment(
    params: { projectId: string; body: PlatformAdhocEnvironmentBody },
    options?: RequestOptions
  ): Promise<PlatformAdhocEnvironmentEnsured> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/ensure-adhoc`,
      { body: params.body },
      options
    );
  }

  /**
   * `POST /projects/{p}/environments/{id}/name` — PROMOTE an ad-hoc
   * environment to a named one, in place.
   *
   * The ONLY promotion path: `updateEnvironment` cannot do it. The platform
   * keeps the two apart because its rename is admin-gated and refuses a row
   * that already has a name, while promotion is member-gated and refuses one
   * that already has a name. Routing promotion through the rename would either
   * open it to members or leave ad-hoc rows unnameable.
   */
  nameEnvironment(
    params: {
      projectId: string;
      environmentId: string;
      body: PlatformEnvironmentNameBody;
    },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/name`,
      { body: params.body },
      options
    );
  }

  /**
   * Only the fields you pass change. Pass `null` for `serverAttachmentId`,
   * `modelId`, `skillSelection`, `secretSelection`, `pluginVersionIds`, or
   * `sandboxImageId` to CLEAR them; omitting a field leaves it alone.
   */
  updateEnvironment(
    params: {
      projectId: string;
      environmentId: string;
      body: PlatformEnvironmentUpdateBody;
    },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}`,
      { body: params.body },
      options
    );
  }

  /**
   * Archive (not delete): the row is kept and can be restored. Archiving frees
   * the name for a new live environment.
   */
  archiveEnvironment(
    params: {
      projectId: string;
      environmentId: string;
      expectedRevision: number;
    },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/archive`,
      { body: { expectedRevision: params.expectedRevision } },
      options
    );
  }

  /**
   * Restore an archived environment. Fails with 409 if the name was taken
   * while it was archived. Plugin pins whose version rows no longer exist at
   * all are dropped — compare the returned `pluginVersionIds` against what you
   * archived to detect that.
   */
  restoreEnvironment(
    params: {
      projectId: string;
      environmentId: string;
      expectedRevision: number;
    },
    options?: RequestOptions
  ): Promise<PlatformEnvironment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/restore`,
      { body: { expectedRevision: params.expectedRevision } },
      options
    );
  }

  // ── Cloud Skills ─────────────────────────────────────────────────────
  //
  // Read-only: the skills visible to the caller in a project, and one skill's
  // detail including its SKILL.md body. Authoring stays on the app surface.

  listProjectSkills(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformProjectSkill>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/skills`,
      {},
      options
    );
  }

  getProjectSkill(
    params: { projectId: string; skillId: string },
    options?: RequestOptions
  ): Promise<PlatformProjectSkillDetail> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/skills/${encodeURIComponent(params.skillId)}`,
      {},
      options
    );
  }

  // ── Agent Plugins ────────────────────────────────────────────────────
  //
  // Read-only: the live plugins installed in a project, and one imported
  // version's detail. Import/enable/disable/uninstall stay in the app.

  listProjectPlugins(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformPlugin>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/plugins`,
      {},
      options
    );
  }

  /**
   * One imported plugin version with its component projections. Addressed by
   * the version id alone — access is the version's own project membership,
   * and historical versions of uninstalled plugins stay readable (eval
   * snapshots and stale environment pins reference them).
   */
  getPluginVersion(
    params: { pluginVersionId: string },
    options?: RequestOptions
  ): Promise<PlatformPluginVersion> {
    return this.request(
      "GET",
      `/plugin-versions/${encodeURIComponent(params.pluginVersionId)}`,
      {},
      options
    );
  }

  // ── Sandbox images ───────────────────────────────────────────────────
  //
  // A project's custom Computer base images. "Image", not "environment": a
  // Project Environment is an unrelated concept and owns that word.

  listImages(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformImage>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/images`,
      {},
      options
    );
  }

  getImage(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformImage> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}`,
      {},
      options
    );
  }

  createImage(
    params: { projectId: string; body: { name: string; blueprint: string } },
    options?: RequestOptions
  ): Promise<PlatformImage> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/images`,
      { body: params.body },
      options
    );
  }

  updateImage(
    params: {
      projectId: string;
      imageId: string;
      body: { name?: string; blueprint?: string };
    },
    options?: RequestOptions
  ): Promise<PlatformImage> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}`,
      { body: params.body },
      options
    );
  }

  /** Lint blueprint YAML without saving it. Always resolves (200); an
   * invalid blueprint is a successful lint with structured errors. */
  validateImageBlueprint(
    params: { projectId: string; body: { blueprint: string } },
    options?: RequestOptions
  ): Promise<PlatformImageBlueprintValidation> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/images/validate`,
      { body: params.body },
      options
    );
  }

  deleteImage(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformImageDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}`,
      {},
      options
    );
  }

  listImageBuilds(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformImageBuild>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}/builds`,
      {},
      options
    );
  }

  /** `POST …/build` — async (202); poll `listImageBuilds` for status. */
  buildImage(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformImageBuildStarted> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}/build`,
      {},
      options
    );
  }

  promoteImage(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformImage> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}/promote`,
      {},
      options
    );
  }

  /** Attach the sandbox image to the caller's computer (re-provisions from the
   * pinned image). */
  useImage(
    params: { projectId: string; imageId: string },
    options?: RequestOptions
  ): Promise<PlatformComputerAttached> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/images/${encodeURIComponent(params.imageId)}/use`,
      {},
      options
    );
  }

  /** Reset the caller's computer to its image (wipes mutable state). */
  resetComputer(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformComputerReset> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/computer/reset`,
      {},
      options
    );
  }

  async launchClimbRound(
    params: {
      projectId: string;
      climbId: string;
      experiment: PlatformExperimentLaunch;
      launch: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalRunCreated & { number: number }> {
    const { projectId, climbId, ...body } = params;
    const send = () =>
      this.request<PlatformEvalRunCreated & { number: number }>(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/climbs/${encodeURIComponent(climbId)}/launch`,
        { body, declareLaunch: true },
        options
      );
    try {
      return await send();
    } catch (error) {
      if (
        options?.signal?.aborted ||
        !(error instanceof PlatformApiError) ||
        (error.status !== 0 && error.status < 500)
      )
        throw error;
      return send();
    }
  }

  /**
   * `POST /projects/{p}/eval-runs` — validates and creates the run, then
   * detaches execution and responds 202. Poll `getEvalRun` until terminal.
   */
  createEvalRun(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformEvalRunCreated> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-runs`,
      { body: params.body, declareLaunch: true },
      options
    );
  }

  /**
   * `GET /projects/{p}/eval-suites/{id}/run-disclosure` — the pre-run
   * disclosure for a launch plan: what happens to the run's content, keyed by
   * the SAME destination-affecting subset `createEvalRun` uses
   * (`caseIds`/`environmentId`/`environmentIds`). Deliberately NOT the
   * estimator's full arg set — `iterationOverride`/`planCount` only scale
   * volume, which is not part of this contract, and the inspector server
   * rejects them rather than silently ignoring them.
   *
   * Throws `PlatformApiError` with code `FEATURE_NOT_SUPPORTED` and
   * `details.reason === "contract_unavailable"` against an inspector
   * deployment too old to compute this — never treat a missing disclosure as
   * "nothing to disclose". This is a GUARANTEE only when the deployment's
   * missing-function error reaches the client unredacted (every non-production
   * Convex environment, and a production one whose redaction the route can
   * unambiguously identify as a missing function). Production Convex can
   * redact that same failure to a generic "Server Error" indistinguishable
   * from a genuine handler crash; the route disambiguates what it safely can
   * (a caller who cannot see the suite at all still gets a 404, never this
   * code), but an ambiguous redacted failure on a suite the caller CAN see
   * surfaces as a 502 `SERVER_UNREACHABLE` instead — this route has no way to
   * independently confirm "not deployed yet" over "deployed and broken" in
   * that one case, and guessing `contract_unavailable` would risk hiding a
   * real incident. A caller cannot rely on this code alone to detect an
   * old deployment in production; a 502 does not imply the contract is
   * available either.
   */
  getEvalRunDisclosure(
    params: {
      projectId: string;
      suiteId: string;
      caseIds?: string[];
      environmentId?: string;
      environmentIds?: string[];
      /**
       * Disclose for a HOST-axis launch — the attached host a run would be
       * stamped with (G4c). Mutually exclusive with `environmentId`/
       * `environmentIds`: a launch plan resolves on exactly one axis, and the
       * route rejects the combination with a 400 rather than letting it reach
       * the backend as an ambiguous query.
       *
       * `runnerCapabilities` is deliberately NOT a parameter here. The
       * inspector route asserts it from the executing process, which is the
       * only honest source for what that process can run; a client-supplied
       * value could claim a harness capability the runner does not have.
       */
      namedHostId?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalRunDisclosure> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/run-disclosure`,
      {
        query: {
          caseIds: params.caseIds?.length
            ? params.caseIds.join(",")
            : undefined,
          environmentId: params.environmentId,
          environmentIds: params.environmentIds?.length
            ? params.environmentIds.join(",")
            : undefined,
          host: params.namedHostId,
        },
      },
      options
    );
  }

  /**
   * `POST /projects/{p}/eval-suites/{id}/environments` — APPEND one
   * environment to the suite's attachments, atomically.
   *
   * Distinct from `updateEvalSuite({ environmentIds })`, which REPLACES the
   * whole list: an append built on that is a read-modify-write across two
   * round trips, and a concurrent attach landing in between is silently
   * detached. Idempotent — attaching an already-attached environment reports
   * `attached: false` and changes nothing.
   */
  attachEvalSuiteEnvironment(
    params: { projectId: string; suiteId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteEnvironmentAttached> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/environments`,
      { body: { environmentId: params.environmentId } },
      options
    );
  }

  /**
   * `POST /projects/{p}/eval-run-groups` — launch ONE run per target (attached
   * environments, or attached named hosts) under a single server-minted group
   * id, and respond 202 with a per-target receipt.
   *
   * The server bounds the fan-out and validates every target before launching
   * any of them. Separate `createEvalRun` calls with the same `runGroupId`
   * do not get this up-front validation.
   *
   * A per-target failure does not abort its siblings, so read `outcome` rather
   * than treating the 202 as "everything started".
   */
  createEvalRunGroup(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformEvalRunGroupCreated> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-run-groups`,
      { body: params.body, declareLaunch: true },
      options
    );
  }

  /**
   * `POST /projects/{p}/eval-suites` — author a runnable suite from test-case
   * definitions and return the new suite id. Synchronous (does NOT run the
   * suite; execute it with `createEvalRun`). The same path serves `GET` for
   * `listEvalSuites`.
   */
  createEvalSuite(
    params: { projectId: string; body: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteCreated> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-suites`,
      { body: params.body },
      options
    );
  }

  /**
   * `POST /projects/{p}/eval-suites/from-file` — resolve or create a
   * file-owned suite by declared id. Lookup is by declared id within the
   * project, never by name. A UI-authored suite has no declared id and
   * cannot be claimed.
   *
   * `verdictPolicyDefaults` is pinned to its type rather than left inside the
   * untyped bag. It is the one member of this body whose in-memory
   * counterpart has a DIFFERENT shape — the suite-file loader resolves
   * `validity.minEligibleTrials` into a `coverage` union — and an untyped body
   * let the resolved shape reach a strict route validator, which rejected
   * every hosted `eval run --file` upload. Typing the field makes that
   * substitution a compile error instead of a runtime rejection.
   */
  syncFileOwnedEvalSuite(
    params: {
      projectId: string;
      body: Record<string, unknown> & {
        verdictPolicyDefaults?: PlatformEvalVerdictPolicyDefaults;
      };
    },
    options?: RequestOptions
  ): Promise<PlatformFileOwnedEvalSuiteSynced> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-suites/from-file`,
      { body: params.body },
      options
    );
  }

  getEvalRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRun> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}`,
      {},
      options
    );
  }

  /**
   * `GET /projects/{p}/eval-runs/{runId}/decision-summary` — the canonical run
   * decision contract: the verdict, the unit its counts are in, the run's own
   * `EvalVerdictDecision` when it has one, and one page of per-trial
   * diagnostics.
   *
   * ADDITIVE, and newer than most deployments: an API that predates it answers
   * `404`. A caller that must work against both should use the exported
   * `readEvalRunDecisionSummary` helper, which falls back over
   * `listEvalRunIterations` and the same contract assembler rather than
   * creating a summary of its own.
   *
   * `cursor`/`limit` page the DIAGNOSTICS, using the same cursors
   * `listEvalRunIterations` issues. The response says whether the page it
   * returned is the whole non-passing set.
   */
  getEvalRunDecisionSummary(
    params: {
      projectId: string;
      runId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalRunDecisionSummary> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/decision-summary`,
      { query: { cursor: params.cursor, limit: params.limit } },
      options
    );
  }

  /**
   * One page of a suite's materialized stage analytics, newest run-completion
   * first — one complete `EvalStageAnalyticsV1` document per RUN.
   *
   * Each item stands alone: the overall funnel plus the intent, model and host
   * MARGINAL slices for that one run. There is deliberately no cross-run merge
   * here or anywhere in the SDK — two funnels averaged together describe no run
   * — so a caller that wants a comparison renders runs side by side under
   * `stageAnalyticsParityBlockers`, never by summing these documents.
   *
   * `from`/`to` are INCLUSIVE epoch MILLISECONDS over the run's completion
   * stamp (not ISO strings), matching the storage boundary exactly; `from`
   * greater than `to` is a `400`. Runs that never completed carry no stamp and
   * are excluded by any `from` bound. `runGroupId` narrows to one comparison
   * group. `limit` is 1..100 and defaults to 25 — these documents are large.
   *
   * NEWER than most deployments, and NOT backfilled: an API that predates it
   * answers `404`, and a run that finished before the materializer shipped has
   * no row at all. Both mean UNMEASURED and neither is a zeroed funnel — there
   * is no client-side reconstruction to fall back to, by design.
   */
  listEvalSuiteStageAnalytics(
    params: {
      projectId: string;
      suiteId: string;
      from?: number;
      to?: number;
      runGroupId?: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalStageAnalytics>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/stage-analytics`,
      {
        query: {
          from: params.from,
          to: params.to,
          runGroupId: params.runGroupId,
          cursor: params.cursor,
          limit: params.limit,
        },
      },
      options
    );
  }

  /**
   * ONE run's materialized stage-analytics document — the same
   * `EvalStageAnalyticsV1` the suite listing returns, addressed by run.
   *
   * Not a convenience wrapper around the listing. `listEvalSuiteStageAnalytics`
   * pages a suite newest-first, so reaching a specific run through it means
   * walking pages until that run appears — unbounded work whose cost grows with
   * how long ago the run finished, and which cannot answer at all once the run
   * falls outside the caller's window. A reader that already knows the run
   * asks for the run.
   *
   * `404` means one of two different things, and the API does not distinguish
   * them on purpose: the run is not visible to this caller, or it has no
   * document. Both are UNMEASURED to a reader, and separating them would leak
   * the existence of runs in projects the caller cannot see.
   *
   * NOT backfilled, same as the listing: a run that terminalized before the
   * materializer shipped has no row, and that absence is the honest answer. No
   * client-side reconstruction exists to fall back on, by design.
   */
  getEvalRunStageAnalytics(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalStageAnalytics> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/stage-analytics`,
      {},
      options
    );
  }

  /**
   * ONE run's suite quality-gate report, evaluated by the platform against
   * the suite's stored policy.
   *
   * A 404 after the run itself was retrieved is NEVER "no policy" —
   * `not_configured` is a 200 report. A deployment that predates the route
   * is FEATURE_NOT_SUPPORTED (bare 404 or 501), not proof the suite has
   * none.
   */
  getEvalRunGate(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRunGate> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/gate`,
      {},
      options
    );
  }

  /**
   * ONE run's materialized route-facts document, addressed by run.
   *
   * `404` means one of two different things, and the API does not distinguish
   * them on purpose: the run is not visible to this caller, or it has no
   * document. Both are UNMEASURED to a reader, and separating them would leak
   * the existence of runs in projects the caller cannot see.
   *
   * NOT backfilled, same as stage analytics: a run that terminalized before
   * the materializer shipped has no row, and that absence is the honest
   * answer. No client-side reconstruction exists to fall back on, by design.
   */
  getEvalRunRouteFacts(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRouteFacts> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/route-facts`,
      {},
      options
    );
  }

  /**
   * ONE run's SERVER FACTS: the snapshot it ran against, and what the setup
   * phase observed.
   *
   * COMPUTED ON READ, which is the difference from the three documents above.
   * There is no materializer and no backfill window: a run that finished
   * before this shipped still answers, because the answer is derived from the
   * snapshot the run already stored. A run with no snapshot answers
   * `state: "unavailable"` with a reason — a measured fact about that run,
   * not a missing document.
   *
   * Everything it returns is a FACT and none of it is a verdict: a tool count
   * is not a defect, a connect duration is not a failure, and a precheck is a
   * signal. Nothing here feeds a gate.
   */
  getEvalRunServerFacts(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalServerFacts> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/server-facts`,
      {},
      options
    );
  }

  /**
   * Draft a rewritten tool description from a finished run's failed
   * trials. SPENDS a small model budget; poll
   * {@link getEvalDescriptionExperiment} rather than re-proposing.
   *
   * HTTP route lands in a follow-up. This client method is the typed
   * half so a later inspector can call it.
   */
  proposeEvalDescriptionRewrite(
    params: {
      projectId: string;
      runId: string;
      toolName: string;
      caseIds?: string[];
    },
    options?: RequestOptions
  ): Promise<PlatformEvalDescriptionExperiment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/description-experiments`,
      {
        body: {
          toolName: params.toolName,
          ...(params.caseIds ? { caseIds: params.caseIds } : {}),
        },
      },
      options
    );
  }

  /**
   * Launch the two-arm description experiment (original + rewrite).
   * SPENDS eval-iteration credits: planned trials = cases × R × 2,
   * refused over the cap (default 200, hard 400).
   */
  startEvalDescriptionExperiment(
    params: {
      projectId: string;
      experimentId: string;
      caseScope?: "all" | "affected";
      iterationOverride?: number;
      maxTrials?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalDescriptionExperiment> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-description-experiments/${encodeURIComponent(
        params.experimentId
      )}/start`,
      {
        body: {
          ...(params.caseScope !== undefined
            ? { caseScope: params.caseScope }
            : {}),
          ...(params.iterationOverride !== undefined
            ? { iterationOverride: params.iterationOverride }
            : {}),
          ...(params.maxTrials !== undefined
            ? { maxTrials: params.maxTrials }
            : {}),
        },
        // This route LAUNCHES RUNS — one per experiment arm — and reads the
        // launch headers to stamp both. Without the opt-in, a CLI or MCP
        // client's experiment produced two runs badged `API` with no commit
        // metadata, which also costs the commit-keyed baseline lookup.
        declareLaunch: true,
      },
      options
    );
  }

  /**
   * One description-experiment document, including its report when
   * materialised. `404` means the experiment is not visible to this
   * caller.
   */
  getEvalDescriptionExperiment(
    params: { projectId: string; experimentId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalDescriptionExperiment> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-description-experiments/${encodeURIComponent(
        params.experimentId
      )}`,
      {},
      options
    );
  }

  /**
   * Experiments already attached to a source run. Empty list when none
   * have been proposed — that is unmeasured, not an error.
   */
  listEvalDescriptionExperimentsForRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<{ items: PlatformEvalDescriptionExperiment[] }> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/description-experiments`,
      {},
      options
    );
  }

  /**
   * Start (or with `force`, rerun) the run's findings analysis, the one the
   * app's run page runs. Included with MCPJam; counts against the daily
   * insight quota. Poll `getEvalRun().insights` rather than re-requesting.
   */
  requestEvalRunInsights(
    params: { projectId: string; runId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformEvalRunInsightsRequested> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/insights`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  /** Cancel a running analysis; a 409 when none is running. */
  cancelEvalRunInsights(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRunInsightsCanceled> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/insights`,
      {},
      options
    );
  }

  /** Build (or with `force`, rebuild) the findings an analysis explains. */
  buildEvalRunFindings(
    params: { projectId: string; runId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformEvalRunFindingsBuildRequested> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/findings/build`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  /**
   * Preview a judge rubric using stored evidence. Spends model budget without
   * changing saved verdicts. Resume a bounded result with its continuation
   * and the unchanged draft.
   */
  backtestEvalRunJudge(
    params: JudgeBacktestRequest & { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<JudgeBacktestReport> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/judge/backtest`,
      {
        body: {
          rubric: params.rubric,
          ...(params.continuation ? { continuation: params.continuation } : {}),
        },
      },
      options
    );
  }

  backtestEvalRun(
    params: {
      projectId: string;
      runId: string;
      draft: EvalBacktestDraft;
      continuation?: EvalBacktestContinuation;
    },
    options?: RequestOptions
  ): Promise<EvalBacktestReport> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/backtest`,
      {
        body: {
          ...params.draft,
          ...(params.continuation ? { continuation: params.continuation } : {}),
        },
      },
      options
    );
  }

  /**
   * Request (or with `force`, re-request) LLM-as-judge grading of a finished
   * run. SPENDS the org's model budget; poll `getEvalRun().judges` rather than
   * re-requesting.
   *
   * `enable` grades a run whose config snapshot has the judge OFF. It is a
   * per-run answer, not a suite edit — grading reads the snapshot pinned when
   * the run was created, so turning the judge on for the suite does not reach
   * an already-recorded run.
   */
  requestEvalRunJudge(
    params: {
      projectId: string;
      runId: string;
      force?: boolean;
      scope?: "all" | "failed";
      enable?: boolean;
      model?: string;
      /** The judge's selection for this run (effort included); names `model`. */
      modelSelection?: ModelSelection;
      threshold?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalRunJudgeRequested> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/judge`,
      {
        body: {
          ...(params.scope ? { scope: params.scope } : {}),
          ...(params.force === true ? { force: true } : {}),
          ...(params.enable !== undefined ? { enable: params.enable } : {}),
          ...(params.model !== undefined ? { model: params.model } : {}),
          ...(params.modelSelection !== undefined
            ? { modelSelection: params.modelSelection }
            : {}),
          ...(params.threshold !== undefined
            ? { threshold: params.threshold }
            : {}),
        },
      },
      options
    );
  }

  /**
   * The repositories in an organization whose pull requests run an eval suite,
   * plus what the MCPJam GitHub App can reach.
   */
  listEvalCheckRepos(
    params: { organizationId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalCheckRepos> {
    return this.request(
      "GET",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/eval-check-repos`,
      {},
      options
    );
  }

  /**
   * Connect a repository so its pull requests run one eval suite.
   *
   * `outagePolicy` is required rather than defaulted: it decides what a check
   * reports when MCPJam cannot conclude, and a surface that picks silently is
   * the one that produces repositories nobody chose a policy for.
   */
  connectEvalCheckRepo(
    params: {
      organizationId: string;
      projectId: string;
      suiteId: string;
      repo: string;
      outagePolicy: "fail_open" | "fail_closed";
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCheckRepoConnected> {
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/eval-check-repos`,
      {
        body: {
          projectId: params.projectId,
          suiteId: params.suiteId,
          repo: params.repo,
          outagePolicy: params.outagePolicy,
        },
      },
      options
    );
  }

  /**
   * One page of a suite's settings history, newest first.
   *
   * Rows carry no snapshots; this answers "what changed and when", not "what
   * did the whole configuration look like".
   */
  listEvalSuiteRevisions(
    params: {
      projectId: string;
      suiteId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalSuiteRevision>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/revisions`,
      { query: { cursor: params.cursor, limit: params.limit } },
      options
    );
  }

  listEvalRunIterations(
    params: {
      projectId: string;
      runId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalIteration>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/iterations`,
      { query: { cursor: params.cursor, limit: params.limit } },
      options
    );
  }

  exploreEvalGoals(
    params: { projectId: string; body: z.infer<typeof exploreEvalGoalsSchema> },
    options?: RequestOptions
  ): Promise<{ requestId: string }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-goals/explore`,
      { body: exploreEvalGoalsSchema.parse(params.body) },
      options
    );
  }

  reviewEvalGoals(
    params: { projectId: string; body: z.infer<typeof reviewEvalGoalsSchema> },
    options?: RequestOptions
  ): Promise<z.infer<typeof goalReviewSchema>> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-goals/review`,
      { body: reviewEvalGoalsSchema.parse(params.body) },
      options
    );
  }

  decideEvalGoal(
    params: { projectId: string; body: z.infer<typeof decideEvalGoalSchema> },
    options?: RequestOptions
  ): Promise<{ goalId?: string }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-goals/decide`,
      { body: decideEvalGoalSchema.parse(params.body) },
      options
    );
  }

  getEvalPersonaAccounts(
    params: EvalPersonaAccountScope,
    options?: RequestOptions
  ): Promise<PlatformEvalPersonaAccounts> {
    return this.request("GET", personaAccountsPath(params), {}, options);
  }

  setEvalPersonaAccount(
    params: EvalPersonaAccountScope & EvalPersonaAccountChange,
    options?: RequestOptions
  ): Promise<{ updated: true }> {
    const { serverId, connectionId } = params;
    return this.request(
      "PUT",
      personaAccountsPath(params),
      {
        body: { serverId, connectionId },
      },
      options
    );
  }

  getEvalCoverage(
    params: {
      projectId: string;
      benchmarkIds?: string[];
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<ProjectCoverageRow>> {
    const { projectId, ...input } = params;
    const { benchmarkIds, ...page } = evalCoverageQuerySchema.parse(input);
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/eval-coverage`,
      {
        query: {
          ...pageQuery(page),
          benchmarkIds: benchmarkIds?.length
            ? benchmarkIds.join(",")
            : undefined,
        },
      },
      options
    );
  }

  listEvalJourneys(
    params: { projectId: string; cursor?: string; limit?: number },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalJourneyHead>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/eval-journeys`,
      {
        query: { cursor: params.cursor, limit: params.limit },
      },
      options
    );
  }

  getEvalJourneyRevision(
    params: { projectId: string; revisionId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalJourneyRevision> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/eval-journeys/revisions/${encodeURIComponent(params.revisionId)}`,
      {},
      options
    );
  }

  saveEvalJourney(
    params: { projectId: string; body: SaveEvalJourneyBody },
    options?: RequestOptions
  ): Promise<PlatformSavedEvalJourney> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-journeys`,
      { body: params.body },
      options
    );
  }

  getEvalJourneyPin(
    params: { projectId: string; suiteId: string; caseId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalJourneyPin> {
    return this.request("GET", evalJourneyPinPath(params), {}, options);
  }

  estimateEvalJourney(
    params: { projectId: string; body: EstimateEvalJourneyBody },
    options?: RequestOptions
  ): Promise<PlatformEvalJourneyEstimate> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-journeys/estimate`,
      { body: params.body },
      options
    );
  }

  planEvalBenchmark(
    params: { projectId: string; body: PlanEvalBenchmarkBody },
    options?: RequestOptions
  ): Promise<PlatformBenchmarkPlan> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-benchmarks/plan`,
      { body: params.body },
      options
    );
  }

  runEvalBenchmark(
    params: { projectId: string; body: RunEvalBenchmarkBody },
    options?: RequestOptions
  ): Promise<PlatformBenchmarkRun> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-benchmarks/run`,
      { body: params.body, declareLaunch: true },
      options
    );
  }

  pinEvalBenchmarkJourney(
    params: { projectId: string; body: PinEvalBenchmarkJourneyBody },
    options?: RequestOptions
  ): Promise<{ caseId: string }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-benchmarks/pin`,
      { body: params.body },
      options
    );
  }

  runEvalJourney(
    params: { projectId: string; body: RunEvalJourneyBody },
    options?: RequestOptions
  ): Promise<PlatformEvalJourneyRun> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/eval-journeys/run`,
      { body: params.body, declareLaunch: true },
      options
    );
  }

  adoptEvalJourney(
    params: {
      projectId: string;
      suiteId: string;
      caseId: string;
      body: AdoptEvalJourneyBody;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalJourneyPin> {
    return this.request(
      "PUT",
      evalJourneyPinPath(params),
      { body: params.body },
      options
    );
  }

  /** Verified source of the imported case used by one saved iteration. */
  getEvalIterationOrigin(
    params: { projectId: string; runId: string; iterationId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalIterationOriginResult> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/eval-runs/${encodeURIComponent(
        params.runId
      )}/iterations/${encodeURIComponent(params.iterationId)}/origin`,
      {},
      options
    );
  }

  /** Full trace envelope (messages + analysis) for one iteration. */
  getEvalIterationTrace(
    params: { projectId: string; runId: string; iterationId: string },
    options?: RequestOptions
  ): Promise<unknown> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(
        params.runId
      )}/iterations/${encodeURIComponent(params.iterationId)}/trace`,
      {},
      options
    );
  }

  /** Cancel an in-flight run; returns the run in its (now cancelled) state. */
  cancelEvalRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRun> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/cancel`,
      {},
      options
    );
  }

  /**
   * What a `failed_cases` rerun of this run would execute — the platform's
   * own selection (any case with a trial that is not completed and passed;
   * cancelled and skipped trials do not count). Read-only.
   */
  getEvalRunRerunPreview(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalRunRerunPreview> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/rerun-preview`,
      {},
      options
    );
  }

  /**
   * Rerun a finished run's failed cases as a new run stamped with
   * `rerunOfRunId`. Refused with `409` (`details.reason`
   * `RERUN_NOTHING_TO_RERUN` / `RERUN_SOURCE_NOT_TERMINAL`) when nothing
   * qualifies or the run is still in flight.
   */
  rerunEvalRun(
    params: { projectId: string; runId: string } & PlatformEvalRunRerunBody,
    options?: RequestOptions
  ): Promise<PlatformEvalRunRerunCreated> {
    const { projectId, runId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        projectId
      )}/eval-runs/${encodeURIComponent(runId)}/rerun`,
      { body, declareLaunch: true },
      options
    );
  }

  // ── Gate waivers ──────────────────────────────────────────────────────
  //
  // An audited, time-boxed override of a run's gate. Three calls, and the
  // asymmetry between them is deliberate: WAIVING is manage-tier, while
  // READING is available to anyone who can see the run — a waiver only its
  // grantors can see is not a visible waiver, and visibility is half the
  // requirement.
  //
  // None of these decide authorization; the platform mutation owns that. The
  // client does not pre-judge whether the caller may waive, because a client
  // that guesses wrong either blocks a legitimate override or lets an
  // illegitimate one look accepted until the write fails.

  /**
   * Grant a waiver over a failing run's gate.
   *
   * `reason` is stored UNREDACTED for the life of the suite: any surface
   * collecting one must warn the human first (`GATE_WAIVER_REASON_NOTICE`).
   * `expiresAt` is epoch ms, must be in the future, and is capped at 30 days
   * out by the platform — there is no way to ask for a permanent waiver.
   *
   * Re-waiving an already-waived run answers `status: "conflict"` with the
   * EXISTING waiver. That is a normal result, not an error: two active waivers
   * over one run would make "which reason is on the check" a race.
   */
  createGateWaiver(
    params: {
      projectId: string;
      runId: string;
      reason: string;
      expiresAt: number;
    },
    options?: RequestOptions
  ): Promise<PlatformGateWaiverWriteResult> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/gate-waivers`,
      { body: { reason: params.reason, expiresAt: params.expiresAt } },
      options
    );
  }

  /**
   * The waiver in force over a run, or `null`.
   *
   * `eval gate` does NOT need this — the run projection already carries
   * `gateWaiver`, so the gating path folds a waiver in without a second round
   * trip. This is the explicit read, for asking the question on its own.
   */
  getGateWaiver(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformGateWaiverRead> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/gate-waivers`,
      {},
      options
    );
  }

  /**
   * Revoke a waiver, putting the gate back.
   *
   * IDEMPOTENT: revoking an already-revoked waiver answers
   * `status: "already_revoked"` and is a SUCCESS, not an error — restamping it
   * would rewrite who actually ended the waiver.
   */
  revokeGateWaiver(
    params: { projectId: string; runId: string; waiverId: string },
    options?: RequestOptions
  ): Promise<PlatformGateWaiverWriteResult> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(
        params.runId
      )}/gate-waivers/${encodeURIComponent(params.waiverId)}`,
      {},
      options
    );
  }

  // ── Directory readiness ───────────────────────────────────────────────
  //
  // Asynchronous by design: a readiness run dials somebody else's server,
  // walks its redirect chain, discovers its authorization metadata and lists
  // its tools. A start answers `202` with a run id and everything after it is
  // a separate call.
  //
  // The TARGET comes from the saved server the path names, never from a body.
  // These methods have no URL parameter for the same reason the endpoint has
  // no URL field: a caller cannot point a hosted run at an arbitrary host.

  /**
   * Start a Claude connector-directory readiness run.
   *
   * Deterministic grading is FREE. `includeLlmObservations` is the only field
   * that can spend, and it defaults off.
   */
  startClaudeReadinessRun(
    params: {
      projectId: string;
      serverId: string;
    } & PlatformReadinessStartBody,
    options?: RequestOptions
  ): Promise<PlatformReadinessRunReceipt> {
    // Explicit picks, not a rest spread. The endpoint's body schema is
    // `strictObject`, and TypeScript's structural typing lets a caller hand a
    // WIDER object to this parameter — so a spread would forward whatever else
    // that object carries and turn a valid start into a 400. Worse, the
    // rejected request never reaches the idempotency key, so the caller's
    // retry dedupes against nothing. `publishScenario` picks for the same
    // reason.
    const { projectId, serverId } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/servers/${encodeURIComponent(
        serverId
      )}/readiness-runs/claude`,
      { body: pickReadinessStartBody(params) },
      options
    );
  }

  /**
   * Start an OpenAI plugin-directory readiness run.
   *
   * `submissionMode` is required by the TYPE as well as by the endpoint,
   * because it is never inferred: a run with no declared shape reads as
   * `mcp-only`, which reports the package lane not-applicable and turns a
   * missing input into a clean bill of health.
   */
  startOpenAIReadinessRun(
    params: {
      projectId: string;
      serverId: string;
    } & PlatformOpenAIReadinessStartBody,
    options?: RequestOptions
  ): Promise<PlatformReadinessRunReceipt> {
    // Explicit picks — see `startClaudeReadinessRun`.
    const { projectId, serverId, submissionMode } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/servers/${encodeURIComponent(
        serverId
      )}/readiness-runs/openai`,
      { body: { ...pickReadinessStartBody(params), submissionMode } },
      options
    );
  }

  /**
   * Start a Muse (Meta) connector readiness run.
   *
   * Free, and only ever free: Muse has no AI observations, so the body has no
   * field that can spend.
   */
  startMuseReadinessRun(
    params: {
      projectId: string;
      serverId: string;
    } & PlatformMuseReadinessStartBody,
    options?: RequestOptions
  ): Promise<PlatformReadinessRunReceipt> {
    // Explicit picks — see `startClaudeReadinessRun`.
    const { projectId, serverId, idempotencyKey } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/servers/${encodeURIComponent(
        serverId
      )}/readiness-runs/muse`,
      { body: pickReadinessStartBody({ idempotencyKey }) },
      options
    );
  }

  /** Lane statuses, coverage and the observation axis. Poll this. */
  getReadinessRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformReadinessRun> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/readiness-runs/${encodeURIComponent(params.runId)}`,
      {},
      options
    );
  }

  listReadinessRuns(
    params: {
      projectId: string;
      readinessKind?: PlatformReadinessKind;
      serverId?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformReadinessRun>> {
    const { projectId, ...query } = params;
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/readiness-runs`,
      { query },
      options
    );
  }

  /**
   * Cancel an in-flight run.
   *
   * The executing node learns about this on its next heartbeat and aborts the
   * run in flight — which matters more than the row's status, because the
   * thing being stopped is traffic to somebody else's server.
   */
  cancelReadinessRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<{ runId: string; projectId: string; status: string }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/readiness-runs/${encodeURIComponent(params.runId)}/cancel`,
      {},
      options
    );
  }

  /**
   * Run again a run that stopped on the server and was re-queued, which a
   * read reports as `resumable`. Only the person who started it can: the
   * server is authorized again with their credentials. Poll the run after.
   */
  resumeReadinessRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformReadinessRunReceipt> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/readiness-runs/${encodeURIComponent(params.runId)}/resume`,
      {},
      options
    );
  }

  /**
   * The full report: every finding, with its class, provenance, citation and
   * remediation.
   *
   * Returned as `unknown` deliberately. The report's shape is the SDK's
   * `ClaudeReadinessResult` / `OpenAIReadinessResult`, and importing either
   * here would pull the whole readiness result model into the platform entry —
   * which is loaded by surfaces that only ever render a lane status. A caller
   * that wants the narrow type imports it from `@mcpjam/sdk/browser` and
   * narrows on `readinessKind`.
   */
  getReadinessReport(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<unknown> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/readiness-runs/${encodeURIComponent(params.runId)}/report`,
      {},
      options
    );
  }

  /**
   * Start a persisted conformance run against a saved server.
   *
   * The target is the saved server the path names — never a caller URL.
   * OAuth is not startable here. Returns a receipt; poll `getConformanceRun`.
   */
  startConformanceRun(
    params: {
      projectId: string;
      serverId: string;
      suites?: PlatformConformanceSuiteKind[];
      idempotencyKey?: string;
      protocolVersion?: string;
      engineVersion?: string;
      /** `saved`, the default, runs the server's saved conformance settings. */
      settings?: "saved" | "none";
    },
    options?: RequestOptions
  ): Promise<PlatformConformanceRunReceipt> {
    const {
      projectId,
      serverId,
      suites,
      idempotencyKey,
      protocolVersion,
      engineVersion,
      settings,
    } = params;
    const body: Record<string, unknown> = {};
    if (suites !== undefined) body.suites = suites;
    if (idempotencyKey !== undefined) body.idempotencyKey = idempotencyKey;
    if (protocolVersion !== undefined) body.protocolVersion = protocolVersion;
    if (engineVersion !== undefined) body.engineVersion = engineVersion;
    if (settings !== undefined) body.settings = settings;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/servers/${encodeURIComponent(
        serverId
      )}/conformance-runs`,
      // The launch headers say which client started the run, as for evals.
      { body, declareLaunch: true },
      options
    );
  }

  getConformanceRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformConformanceRun> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/conformance-runs/${encodeURIComponent(params.runId)}`,
      {},
      options
    );
  }

  listConformanceRuns(
    params: {
      projectId: string;
      serverId?: string;
      limit?: number;
      cursor?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformConformanceRun>> {
    const { projectId, ...query } = params;
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/conformance-runs`,
      { query },
      options
    );
  }

  getConformanceReport(
    params: { projectId: string; runId: string; cursor?: string },
    options?: RequestOptions
  ): Promise<PlatformConformanceReport> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/conformance-runs/${encodeURIComponent(params.runId)}/report`,
      params.cursor ? { query: { cursor: params.cursor } } : {},
      options
    );
  }

  /** One check of a stored run in full; `suite` only when an id is in two. */
  getConformanceCheck(
    params: {
      projectId: string;
      runId: string;
      checkId: string;
      suite?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformConformanceCheck> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/conformance-runs/${encodeURIComponent(
        params.runId
      )}/checks/${encodeURIComponent(params.checkId)}`,
      params.suite ? { query: { suite: params.suite } } : {},
      options
    );
  }

  /** One row per authored step (status + reason + evidence) for one iteration. */
  getEvalRunSteps(
    params: { projectId: string; runId: string; iterationId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalStepsPage> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(
        params.runId
      )}/iterations/${encodeURIComponent(params.iterationId)}/steps`,
      {},
      options
    );
  }

  /**
   * `GET /projects/{p}/eval-runs/{runId}/compare` — this run against a
   * baseline.
   *
   * Omitting `baseRunId` selects the nearest earlier COMPLETED run in the same
   * suite. Baseline resolution is server-side on purpose: `listEvalSuiteRuns`
   * has no cursor, so a client-side walk cannot be bounded-correct, and the
   * policy belongs beside the backend's other baseline resolvers.
   *
   * THROWS `PlatformApiError` (404, `details.reason === "BASELINE_NOT_FOUND"`)
   * when no baseline resolves — a suite's first run, or one whose whole lookup
   * window never completed. That is an incomplete comparison, not a failing
   * one; callers must not map it to a regression.
   */
  compareEvalRun(
    params: {
      projectId: string;
      runId: string;
      baseRunId?: string;
      /**
       * Pin the baseline by SOURCE SHA instead of run id. Mutually exclusive
       * with `baseRunId` — sending both is a 400. A SHA that resolves to no
       * completed run in the suite is the ordinary BASELINE_NOT_FOUND 404, not
       * this error: "we looked and established nothing" stays distinct from
       * "you asked for something impossible".
       */
      baseCommitSha?: string;
      previewChars?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformRunCompare> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-runs/${encodeURIComponent(params.runId)}/compare`,
      {
        query: {
          baseRunId: params.baseRunId,
          baseCommitSha: params.baseCommitSha,
          previewChars: params.previewChars,
        },
      },
      options
    );
  }

  listEvalSuiteRuns(
    params: { projectId: string; suiteId: string; limit?: number },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalRun>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/runs`,
      { query: { limit: params.limit } },
      options
    );
  }

  // ── Eval suite/case editing ──────────────────────────────────────────

  getEvalSuite(
    params: { projectId: string; suiteId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteDetail> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}`,
      {},
      options
    );
  }

  updateEvalSuite(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteDetail> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}`,
      withFileSyncMarker(params.body),
      options
    );
  }

  deleteEvalSuite(
    params: {
      projectId: string;
      suiteId: string;
      /** See `deleteEvalCase`. A query param for the same reason. */
      declaredSuiteId?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}`,
      { query: { declaredSuiteId: params.declaredSuiteId } },
      options
    );
  }

  setEvalSuiteSchedule(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalSuiteDetail> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/schedule`,
      withFileSyncMarker(params.body),
      options
    );
  }

  listEvalCases(
    params: { projectId: string; suiteId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformEvalCase>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/cases`,
      {},
      options
    );
  }

  getEvalCase(
    params: { projectId: string; suiteId: string; caseId: string },
    options?: RequestOptions
  ): Promise<PlatformEvalCase> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(
        params.suiteId
      )}/cases/${encodeURIComponent(params.caseId)}`,
      {},
      options
    );
  }

  createEvalCase(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCase> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/cases`,
      withFileSyncMarker(params.body),
      options
    );
  }

  /**
   * Author several cases in one call. The bulk form of {@link createEvalCase} —
   * same case body, same identity rules — so an import writes one request per
   * chunk instead of one per case.
   */
  createEvalCases(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCaseBatchResult> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/cases/batch`,
      withFileSyncMarker(params.body),
      options
    );
  }

  updateEvalCase(
    params: {
      projectId: string;
      suiteId: string;
      caseId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCase> {
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(
        params.suiteId
      )}/cases/${encodeURIComponent(params.caseId)}`,
      withFileSyncMarker(params.body),
      options
    );
  }

  deleteEvalCase(
    params: {
      projectId: string;
      suiteId: string;
      caseId: string;
      /**
       * The suite file's `suite.id`, when this delete is that file syncing
       * itself — see `updateEvalSuite`'s body field of the same name. A QUERY
       * PARAM here because the route reads no body at all.
       */
      declaredSuiteId?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCaseDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(
        params.suiteId
      )}/cases/${encodeURIComponent(params.caseId)}`,
      { query: { declaredSuiteId: params.declaredSuiteId } },
      options
    );
  }

  async generateEvalCases(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCasesGenerated> {
    const started = await this.request<
      PlatformEvalCasesGenerated & { jobId?: string }
    >(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/cases/generate`,
      { body: params.body },
      options
    );
    return this.awaitAuthoringJob(params, started, {}, "Generation", options);
  }

  /**
   * AI-author eval cases from a document the caller supplies, then persist the
   * ones that came back clean.
   *
   * Shares the authoring job with generation, so the reply is the same shape:
   * `created` for the cases that landed, `skipped` for drafts the model could
   * not finish, and `reviewUrl` to hand a person the unfinished ones.
   */
  async importEvalCases(
    params: {
      projectId: string;
      suiteId: string;
      body: Record<string, unknown>;
    },
    options?: RequestOptions
  ): Promise<PlatformEvalCasesImported> {
    const { duplicatePolicy, overrideReason } = params.body as {
      duplicatePolicy?: string;
      overrideReason?: string;
    };
    const started = await this.request<
      PlatformEvalCasesImported & { jobId?: string }
    >(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/eval-suites/${encodeURIComponent(params.suiteId)}/cases/import`,
      { body: params.body },
      options
    );
    return this.awaitAuthoringJob(
      params,
      started,
      {
        ...(duplicatePolicy ? { duplicatePolicy } : {}),
        ...(overrideReason ? { overrideReason } : {}),
      },
      "Import",
      options
    );
  }

  /**
   * Follow an authoring job to its end and commit it.
   *
   * The start call answers 202 with a job id whenever the work outran the
   * route's own short wait, so both authoring entry points have to poll. The
   * refusal on timeout names the job id deliberately: starting a second job
   * re-authors and re-bills every case in the document.
   */
  private async awaitAuthoringJob<T>(
    params: { projectId: string; suiteId: string },
    started: T & { jobId?: string },
    commitBody: Record<string, unknown>,
    label: string,
    options?: RequestOptions
  ): Promise<T> {
    if (!started.jobId) return started;
    const jobPath = `/projects/${encodeURIComponent(
      params.projectId
    )}/eval-suites/${encodeURIComponent(
      params.suiteId
    )}/authoring/${encodeURIComponent(started.jobId)}`;
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      options?.signal?.throwIfAborted();
      const status = await this.request<{ status: string; error?: string }>(
        "GET",
        jobPath,
        {},
        options
      );
      if (status.status === "completed") {
        return this.request(
          "POST",
          `${jobPath}/commit`,
          { body: commitBody },
          options
        );
      }
      if (status.status !== "pending")
        throw new Error(status.error ?? `${label} ${status.status}.`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error(
      `${label} is still running. Resume authoring job ${
        started.jobId
      }; do not start another ${label.toLowerCase()}.`
    );
  }

  validateServer(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "validate", options);
  }

  doctorServer(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformDoctorReport> {
    return this.serverOp(params, "doctor", options);
  }

  exportServer(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "export", options);
  }

  /** A saved server's stored revisions, newest first. */
  listServerRevisions(
    params: ServerScope & { limit?: number; cursor?: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformServerRevisionSummary>> {
    const query = pageQuery(params);
    return this.request("GET", serverRevisionsPath(params), { query }, options);
  }

  getServerRevision(
    params: ServerScope & { revisionNumber: number },
    options?: RequestOptions
  ): Promise<PlatformServerRevision> {
    const path = `${serverRevisionsPath(params)}/${params.revisionNumber}`;
    return this.request("GET", path, {}, options);
  }

  /** Compares `fromRevisionNumber` (default: the one before) with `revisionNumber`. */
  diffServerRevisions(
    params: ServerScope & {
      revisionNumber: number;
      fromRevisionNumber?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformServerRevisionDiff> {
    const path = `${serverRevisionsPath(params)}/${params.revisionNumber}/diff`;
    const query = { from: params.fromRevisionNumber };
    return this.request("GET", path, { query }, options);
  }

  listServerTools(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformPage<Record<string, unknown>>> {
    return this.serverOp(params, "tools", options);
  }

  listServerResources(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformPage<Record<string, unknown>>> {
    return this.serverOp(params, "resources", options);
  }

  listServerPrompts(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<PlatformPage<Record<string, unknown>>> {
    return this.serverOp(params, "prompts", options);
  }

  /**
   * `POST /projects/{p}/servers/{s}/tools/call` — execute one tool and return
   * the MCP CallToolResult. Tool-level failures (`isError: true`) are
   * successful calls; only transport/auth errors throw.
   *
   * Sign-in challenges (a server that allows the connection and asks for
   * sign-in on one call):
   * - an HTTP 401 from the MCP server on the call throws `AUTH_REQUIRED`,
   *   which the platform API returns as HTTP 403 (not 401, which would mean
   *   the caller's own API key failed), with the parsed challenge in
   *   `details.authChallenge`;
   * - a completed `isError` result carrying `_meta["mcp/www_authenticate"]`
   *   (the ChatGPT convention) is returned unchanged, with the parsed
   *   challenge added beside it as `authChallenge`.
   */
  callServerTool(
    params: ServerScope & {
      body: {
        /** Saved account ID or name for this call. Defaults to the server's default account. */
        account?: string;
        toolName: string;
        parameters?: Record<string, unknown>;
        /** Makes a write to a mock's records safe to retry; sent as `_meta["mcpjam.com/operationKey"]`. */
        operationKey?: string;
      };
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    // Legacy servers strip unknown fields on tools/call and would use the default.
    const path =
      params.body.account === undefined
        ? "tools/call"
        : "tools/call-with-account";
    return this.serverOp(params, path, options);
  }

  /**
   * `POST /projects/{p}/servers/{s}/widgets/render` — render an MCP App
   * widget headlessly and describe what it produced.
   *
   * Defaults return the widget as an ACCESSIBILITY TREE and omit the
   * screenshot. That is the reverse of the local Inspector route, and
   * deliberate: the caller here is usually a model, for which a base64 image
   * it may not be able to see is the most expensive possible way to say
   * nothing.
   */
  renderServerWidget(
    params: ServerScope & {
      body: PlatformWidgetRenderBody;
    },
    options?: RequestOptions
  ): Promise<PlatformWidgetRender> {
    return this.serverOp(
      params,
      "widgets/render",
      options
    ) as Promise<PlatformWidgetRender>;
  }

  /** Retain a widget on a local Inspector; hosted deployments return 404. */
  createServerWidgetSession(
    params: ServerScope & { body: PlatformWidgetSessionCreateBody },
    options?: RequestOptions
  ): Promise<PlatformWidgetSessionCreated> {
    return this.serverOp(params, "widget-sessions", options);
  }

  /** Read the retained widget's current accessibility tree. */
  getServerWidgetSessionSnapshot(
    params: PlatformWidgetSessionTarget,
    options?: RequestOptions
  ): Promise<PlatformWidgetSessionSnapshot> {
    const path = `${widgetSessionPath(params)}/snapshot`;
    return this.request("GET", path, {}, options);
  }

  /** Apply one coordinate action to the original local widget session. */
  executeServerWidgetSessionAction(
    params: PlatformWidgetSessionTarget & {
      body: { action: PlatformWidgetAction };
    },
    options?: RequestOptions
  ): Promise<PlatformWidgetSessionActionResult> {
    const path = `${widgetSessionPath(params)}/action`;
    return this.request("POST", path, { body: params.body }, options);
  }

  /** Apply a semantic action or assertion to the original local session. */
  executeServerWidgetSessionStep(
    params: PlatformWidgetSessionTarget & {
      body: PlatformWidgetSessionStepBody;
    },
    options?: RequestOptions
  ): Promise<PlatformWidgetSessionStepResult> {
    const path = `${widgetSessionPath(params)}/scripted-step`;
    return this.request("POST", path, { body: params.body }, options);
  }

  /** Dispose the original owner's retained browser; closing is idempotent. */
  closeServerWidgetSession(
    params: PlatformWidgetSessionTarget,
    options?: RequestOptions
  ): Promise<PlatformWidgetSessionClosed> {
    return this.request("DELETE", widgetSessionPath(params), {}, options);
  }

  /** `POST /projects/{p}/servers/{s}/prompts/get` — render one prompt. */
  getServerPrompt(
    params: ServerScope & {
      body: {
        promptName: string;
        arguments?: Record<string, string | number | boolean>;
      };
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "prompts/get", options);
  }

  /** `POST /projects/{p}/servers/{s}/resources/read` — read one resource. */
  readServerResource(
    params: ServerScope & { body: { uri: string } },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "resources/read", options);
  }

  /**
   * `POST /projects/{p}/servers/{s}/skills` — the server's Agent Skills
   * catalog (SEP-2640).
   *
   * Not a page: the catalog is drained server-side, because duplicate-URI
   * detection spans the whole listing and a page boundary would make a
   * contradiction depend on where the caller stopped reading.
   */
  listServerSkills(
    params: ServerScope & { body?: Record<string, unknown> },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "skills", options);
  }

  /**
   * `POST /projects/{p}/servers/{s}/skills/get` — one verified skill by uri.
   *
   * Reaches skills a partial listing never mentioned, which is the reason
   * `skills/get` exists in the SEP at all. Answers with `{ skill }` or with a
   * `{ refusal }` naming the check that failed.
   */
  getServerSkill(
    params: ServerScope & { body: { uri: string } },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "skills/get", options);
  }

  /**
   * `POST /projects/{p}/servers/{s}/skills/read-file` — one verified
   * supporting file, checked against the skill's own manifest.
   */
  readServerSkillFile(
    params: ServerScope & { body: { skillUri: string; resourceUri: string } },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.serverOp(params, "skills/read-file", options);
  }

  /**
   * `POST /projects/{p}/tunnels` — register (or revive) a relay tunnel for a
   * named project server and return the grant the caller hosts the tunnel
   * WebSocket with. Each call rotates the tunnel secret and revokes any
   * previous grant, so this is also the rotation path.
   */
  createTunnel(
    params: { projectId: string; name: string },
    options?: RequestOptions
  ): Promise<PlatformTunnelGrant> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(params.projectId)}/tunnels`,
      { body: { name: params.name } },
      options
    );
  }

  /**
   * `POST /projects/{p}/tunnels/{s}/close` — revoke the live tunnel grant.
   * The server record (and its slug) is kept so the tunnel revives on the
   * next `createTunnel`.
   */
  closeTunnel(
    params: { projectId: string; serverId: string },
    options?: RequestOptions
  ): Promise<PlatformTunnelClosed> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/tunnels/${encodeURIComponent(params.serverId)}/close`,
      {},
      options
    );
  }

  // ── Journeys (the Swarms product's API surface) ─────────────────────────
  //
  // Reads need project membership. LAUNCH and AUTHORING writes are behind the
  // `sandboxes-enabled` beta flag, enforced server-side per organization — an
  // unflagged caller gets FEATURE_UNAVAILABLE from those.
  //
  // `cancelJourneyRun` is NOT gated, deliberately: cancelling reduces exposure
  // and spend, so it has to keep working for an organization that has just lost
  // the flag with a run already in flight. Do not have callers pre-suppress it
  // on a flag check — losing access to the feature is exactly when stopping it
  // matters most.
  //
  // Every route is project-scoped in the PATH and re-checked server-side, so a
  // journey or run id belonging to another of your projects reads as 404
  // rather than crossing over.

  // ── Goals ───────────────────────────────────────────────────────────────
  //
  // What a swarm executes. The `*Journey*` methods below are DEPRECATED
  // compatibility delegates: they keep calling the `/journeys` and
  // `/journey-runs` routes and keep returning their `PlatformJourney*` shapes,
  // which spell the owning id `journeyId`, the batch `waveId` and the
  // per-target count `sessionsPerTarget`. Removed at GA.

  listGoals(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformGoal>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/goals`,
      {},
      options
    );
  }

  listGoalRuns(
    params: {
      projectId: string;
      goalId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformGoalRun>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goals/${encodeURIComponent(params.goalId)}/runs`,
      { query: pageQuery(params) },
      options
    );
  }

  getGoalRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformGoalRun> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-runs/${encodeURIComponent(params.runId)}`,
      {},
      options
    );
  }

  listGoalRunSessions(
    params: {
      projectId: string;
      runId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformGoalRunSession>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-runs/${encodeURIComponent(params.runId)}/sessions`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * Launch a goal. Returns as soon as the run exists — **202**, not a
   * finished run: a fan-out can take hours, so poll `getGoalRun` or watch
   * `listGoalRunSessions`.
   *
   * IDEMPOTENT ON `options.idempotencyKey`, and you want to pass one. A launch
   * spends model credits, so a retry after a dropped response must not run the
   * goal twice; replaying a key returns the ORIGINAL run with
   * `deduped: true`. Omit it and every call starts a new run — the server has
   * nothing to match a retry against, so it treats each as a new launch.
   *
   * Behind the `sandboxes-enabled` beta flag — launching creates exposure and
   * spend, so an unflagged organization gets a 403 here.
   */
  launchGoalRun(
    params: {
      projectId: string;
      goalId: string;
      swarmRunId?: string;
      environmentIds?: string[];
      /**
       * How many of this launch's conversations you expect to be sponsored.
       * A different actual split is a 409 `swarm_funding_changed` (see
       * `describeSwarmFundingChange`) and nothing is created.
       */
      expectedSponsored?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformGoalRunLaunched> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goals/${encodeURIComponent(params.goalId)}/runs`,
      {
        body: {
          ...(params.swarmRunId ? { swarmRunId: params.swarmRunId } : {}),
          ...(params.environmentIds?.length
            ? { environmentIds: params.environmentIds }
            : {}),
          ...(params.expectedSponsored !== undefined
            ? { expectedSponsored: params.expectedSponsored }
            : {}),
        },
      },
      options
    );
  }

  /**
   * Request a stop for a running goal run. Check cleanupPending before treating it as settled.
   *
   * Idempotent: cancelling an already-cancelled run succeeds with
   * `alreadyCanceled: true` rather than conflicting. A run that finished on
   * its own is a 409 — reporting success there would tell you that you stopped
   * something that had already completed.
   *
   * NOT behind the beta flag, unlike launching: stopping a run must keep
   * working for an organization that has lost it.
   */
  cancelGoalRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformGoalRunCanceled> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-runs/${encodeURIComponent(params.runId)}/cancel`,
      {},
      options
    );
  }

  getGoal(
    params: { projectId: string; goalId: string },
    options?: RequestOptions
  ): Promise<PlatformGoal> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goals/${encodeURIComponent(params.goalId)}`,
      {},
      options
    );
  }

  /** IDEMPOTENT ON `options.idempotencyKey`. */
  createGoal(
    params: {
      projectId: string;
      goal: string;
      personaId: string;
      iterations: number;
      maxTurns: number;
      setupWrites?: boolean;
      name?: string;
      swarmId?: string;
      environmentIds?: string[];
      serverAttachmentId?: string;
      hostIds?: string[];
      /** Omitted: the managed defaults. */
      judge?: PlatformGoalJudgeWrite;
    } & PlatformGoalLineage,
    options?: RequestOptions
  ): Promise<PlatformGoal> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/goals`,
      { body },
      options
    );
  }

  /**
   * `null` CLEARS a field; omitting it leaves it alone. That tri-state is the
   * only way to say "stop fanning this goal out across environments".
   *
   * `iterations` and `maxTurns` must move together — they are one
   * config object upstream, so a partial update would need a read-modify-write
   * that could silently clobber a concurrent edit.
   */
  updateGoal(
    params: {
      projectId: string;
      goalId: string;
      name?: string;
      goal?: string;
      environmentIds?: string[] | null;
      serverAttachmentId?: string | null;
      hostIds?: string[];
      iterations?: number;
      maxTurns?: number;
      setupWrites?: boolean;
      /** Fields named are changed; `null` clears the judge to the defaults. */
      judge?: PlatformGoalJudgeWrite | null;
    } & PlatformGoalLineageUpdate,
    options?: RequestOptions
  ): Promise<PlatformGoal> {
    const { projectId, goalId, ...body } = params;
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(projectId)}/goals/${encodeURIComponent(
        goalId
      )}`,
      { body },
      options
    );
  }

  /**
   * ARCHIVES the goal. Its runs, sessions and scorecards stay readable —
   * deleting the results of work that already happened is not what anyone
   * means by removing a goal from their list.
   */
  archiveGoal(
    params: { projectId: string; goalId: string },
    options?: RequestOptions
  ): Promise<PlatformGoalArchived> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goals/${encodeURIComponent(params.goalId)}`,
      {},
      options
    );
  }

  /**
   * Draft goals for a persona. The persona is passed BY VALUE, not by id:
   * the create flow drafts a persona and its goals before either exists,
   * so requiring a saved persona would force you to keep a draft you may
   * discard. Nothing is saved here either.
   */
  generateGoals(
    params: {
      projectId: string;
      persona: { name: string; role: string; notes?: string };
      serverAttachmentId?: string;
      environmentId?: string;
      goalCount?: number;
      description?: string;
      /** Search the product's public docs first; waits at least 200 s. */
      searchDocs?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformGenerationDrafts> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/goals/generate`,
      { body, ...docsSearchWait(params.searchDocs) },
      options
    );
  }

  getGoalRunScorecard(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformRunScorecard> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-runs/${encodeURIComponent(params.runId)}/scorecard`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link listGoals}. Calls the deprecated `/journey` route.
   */
  listJourneys(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformJourney>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/journeys`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link listGoalRuns}. Calls the deprecated `/journey` route.
   */
  listJourneyRuns(
    params: {
      projectId: string;
      journeyId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformJourneyRun>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journeys/${encodeURIComponent(params.journeyId)}/runs`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * @deprecated Use {@link getGoalRun}. Calls the deprecated `/journey` route.
   */
  getJourneyRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformJourneyRun> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journey-runs/${encodeURIComponent(params.runId)}`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link listGoalRunSessions}. Calls the deprecated `/journey` route.
   */
  listJourneyRunSessions(
    params: {
      projectId: string;
      runId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformJourneyRunSession>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journey-runs/${encodeURIComponent(params.runId)}/sessions`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * Launch a journey. Returns as soon as the run exists — **202**, not a
   * finished run: a fan-out can take hours, so poll `getJourneyRun` or watch
   * `listJourneyRunSessions`.
   *
   * IDEMPOTENT ON `options.idempotencyKey`, and you want to pass one. A launch
   * spends model credits, so a retry after a dropped response must not run the
   * journey twice; replaying a key returns the ORIGINAL run with
   * `deduped: true`. Omit it and every call starts a new run — the server has
   * nothing to match a retry against, so it treats each as a new launch.
   *
   * Behind the `sandboxes-enabled` beta flag — launching creates exposure and
   * spend, so an unflagged organization gets a 403 here.
   *
   * @deprecated Use {@link launchGoalRun}. Calls the deprecated `/journey` route.
   */
  launchJourneyRun(
    params: {
      projectId: string;
      journeyId: string;
      waveId?: string;
      environmentIds?: string[];
      expectedSponsored?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformJourneyRunLaunched> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journeys/${encodeURIComponent(params.journeyId)}/runs`,
      {
        body: {
          ...(params.waveId ? { waveId: params.waveId } : {}),
          ...(params.environmentIds?.length
            ? { environmentIds: params.environmentIds }
            : {}),
          ...(params.expectedSponsored !== undefined
            ? { expectedSponsored: params.expectedSponsored }
            : {}),
        },
      },
      options
    );
  }

  /**
   * Request a stop for a running journey run. Check cleanupPending before treating it as settled.
   *
   * Idempotent: cancelling an already-cancelled run succeeds with
   * `alreadyCanceled: true` rather than conflicting. A run that finished on
   * its own is a 409 — reporting success there would tell you that you stopped
   * something that had already completed.
   *
   * NOT behind the beta flag, unlike launching: stopping a run must keep
   * working for an organization that has lost it.
   *
   * @deprecated Use {@link cancelGoalRun}. Calls the deprecated `/journey` route.
   */
  cancelJourneyRun(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformJourneyRunCanceled> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journey-runs/${encodeURIComponent(params.runId)}/cancel`,
      {},
      options
    );
  }

  // ── Personas, swarms, generation (Swarms authoring) ─────────────────────
  //
  // The half of the loop that was missing: `/api/v1` could launch a journey
  // and read its results but could not create one, because a journey needs a
  // persona and there was no way to make a persona outside the app.
  //
  // Creates and updates are behind the `sandboxes-enabled` beta flag. Reads
  // and the soft deletes are not — an org that has just lost the flag must
  // still be able to see and clean up what it authored.

  listPersonas(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformPersona>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/personas`,
      {},
      options
    );
  }

  getPersona(
    params: { projectId: string; personaId: string },
    options?: RequestOptions
  ): Promise<PlatformPersona> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/personas/${encodeURIComponent(params.personaId)}`,
      {},
      options
    );
  }

  /**
   * IDEMPOTENT ON `options.idempotencyKey`, and worth passing even though
   * creating a persona spends nothing: the server replays the key BEFORE it
   * uniquifies the slug, so a retry without one leaves you with a second,
   * near-identical persona named `…-2` rather than the row you already made.
   */
  createPersona(
    params: {
      projectId: string;
      name: string;
      role: string;
      notes?: string;
      avatarShape?: number;
      avatarPalette?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPersona> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/personas`,
      { body },
      options
    );
  }

  updatePersona(
    params: {
      projectId: string;
      personaId: string;
      name?: string;
      role?: string;
      notes?: string;
      avatarShape?: number;
      avatarPalette?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPersona> {
    const { projectId, personaId, ...body } = params;
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(projectId)}/personas/${encodeURIComponent(
        personaId
      )}`,
      { body },
      options
    );
  }

  /**
   * SOFT delete. The persona leaves the roster and cannot be used for new
   * journeys, but historical runs and sessions keep resolving it — a finished
   * run does not lose the character it ran as. A second call answers 404,
   * which cleanup should read as success.
   */
  deletePersona(
    params: { projectId: string; personaId: string },
    options?: RequestOptions
  ): Promise<PlatformPersonaDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/personas/${encodeURIComponent(params.personaId)}`,
      {},
      options
    );
  }

  // ── Project secrets ───────────────────────────────────────────────────────
  //
  // WRITE-ONLY. Every method below returns metadata; none returns a value, and
  // there is deliberately no method that could. A secret is written and
  // delivered into a run, never read back.

  /**
   * List the project's secrets — METADATA ONLY.
   *
   * Returns project-shared secrets plus the CALLER'S OWN personal ones. Another
   * member's personal secret is absent entirely: not redacted, not listed with
   * a hidden value — its name never appears.
   */
  listSecrets(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformSecret>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/secrets`,
      {},
      options
    );
  }

  /** One secret's metadata. Never its value. */
  getSecret(
    params: { projectId: string; secretId: string },
    options?: RequestOptions
  ): Promise<PlatformSecret> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/secrets/${encodeURIComponent(params.secretId)}`,
      {},
      options
    );
  }

  /**
   * Create a secret.
   *
   * THE VALUE BECOMES VISIBLE TO WHATEVER CARRIES THIS CALL. It is in the
   * request body, so it passes through whatever process, log, shell history or
   * transcript the call is made from. Prefer reading it from a file, an
   * environment variable, or stdin rather than pasting it into an argument.
   *
   * `delivery` is required, with no default, because it decides whether the
   * value ends up INSIDE the sandbox:
   *   - `"brokered"` — injected by the egress proxy outside the VM. The box
   *     never holds it. Prevents extraction, not use, and works for HTTPS APIs
   *     only.
   *   - `"materialized"` — a real environment variable in the box, so a CLI can
   *     read it. Extractable by design.
   *
   * `sharing` defaults to `"project"`. A non-admin asking for it is refused,
   * not silently downgraded to personal — a downgrade would look like success
   * and then not reach anyone else's sessions.
   *
   * IDEMPOTENT ON `options.idempotencyKey`, and worth passing: a retried create
   * without one fails as a name conflict with the row the first attempt already
   * made, which is indistinguishable from a genuine collision.
   */
  createSecret(
    params: {
      projectId: string;
      name: string;
      value: string;
      description?: string;
      delivery: "brokered" | "materialized";
      brokerHosts?: string[];
      brokerHeader?: string;
      brokerTemplate?: string;
      sharing?: "user" | "project";
    },
    options?: RequestOptions
  ): Promise<PlatformSecret> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/secrets`,
      { body },
      options
    );
  }

  /**
   * Rotate a secret's value and/or edit its delivery binding.
   *
   * ROTATION REACHES NEW RUNS ONLY. A session already running holds the old
   * value — materialized in its box's environment, or inside an egress
   * transform that cannot be read back — and there is no safe way to replace it
   * mid-run.
   *
   * `name` and `sharing` are absent on purpose: both are immutable. Renaming
   * would break the workflows that reference the environment variable, and
   * re-sharing would change who has been handed the value without changing the
   * value. Delete and recreate for either.
   */
  updateSecret(
    params: {
      projectId: string;
      secretId: string;
      value?: string;
      /** `null` clears the description; omit to leave it unchanged. */
      description?: string | null;
      delivery?: "brokered" | "materialized";
      brokerHosts?: string[];
      brokerHeader?: string;
      brokerTemplate?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformSecret> {
    const { projectId, secretId, ...body } = params;
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(projectId)}/secrets/${encodeURIComponent(
        secretId
      )}`,
      { body },
      options
    );
  }

  /**
   * Delete a secret — HARD. The row and the ciphertext both go.
   *
   * Not blocked when an environment still selects it: the selection resolver
   * drops ids that no longer resolve, and refusing would make a leaked
   * credential un-revokable until someone edited every environment naming it.
   * Revocation is never gated on cleanup.
   */
  deleteSecret(
    params: { projectId: string; secretId: string },
    options?: RequestOptions
  ): Promise<PlatformSecretDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/secrets/${encodeURIComponent(params.secretId)}`,
      {},
      options
    );
  }

  /**
   * Read an organization's spend budget.
   *
   * Any member may read it. A member who cannot RAISE the ceiling still needs
   * to know it exists, because it is what refused their run.
   */
  getSpendBudget(
    params: { organizationId: string },
    options?: RequestOptions
  ): Promise<PlatformSpendBudget> {
    return this.request(
      "GET",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/spend-budget`,
      {},
      options
    );
  }

  /**
   * Set or replace the spend budget. ORG ADMIN ONLY.
   *
   * `capUsd` is rounded to the cent, and the response is read back from the
   * store rather than echoed — a caller that sent $50.004 sees what was kept.
   *
   * `alertPercents` REPLACES the whole set; omitting it leaves the stored one
   * alone. Reaching the cap always alerts, so 100 is rejected: it would name
   * the same threshold twice.
   *
   * Reaching the cap makes MCPJam-billed work refuse with
   * `spend_budget_reached`. That is NOT the credit-exhausted refusal and must
   * not be answered by selling credits — the organization set this ceiling on
   * itself, and only raising or clearing it changes the answer.
   */
  setSpendBudget(
    params: {
      organizationId: string;
      capUsd: number;
      alertPercents?: number[];
    },
    options?: RequestOptions
  ): Promise<PlatformSpendBudget> {
    const { organizationId, ...body } = params;
    return this.request(
      "PUT",
      `/organizations/${encodeURIComponent(organizationId)}/spend-budget`,
      { body },
      options
    );
  }

  /**
   * Remove the ceiling, leaving the organization uncapped. ORG ADMIN ONLY.
   *
   * The window's spend counter SURVIVES: it is a record of what was spent,
   * not of what the budget was, and clearing a budget does not unspend money.
   * Setting a new cap therefore takes effect against the spend already made in
   * the current window.
   */
  clearSpendBudget(
    params: { organizationId: string },
    options?: RequestOptions
  ): Promise<PlatformSpendBudget> {
    return this.request(
      "DELETE",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/spend-budget`,
      {},
      options
    );
  }

  /**
   * List an organization's trace destinations — METADATA ONLY.
   *
   * Header NAMES appear; their values never do, on this or any other call.
   */
  listTraceDestinations(
    params: { organizationId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformTraceDestination>> {
    return this.request(
      "GET",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations`,
      {},
      options
    );
  }

  /** One destination's configuration and delivery health. Never its header values. */
  getTraceDestination(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformTraceDestination> {
    return this.request(
      "GET",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(params.destinationId)}`,
      {},
      options
    );
  }

  /**
   * Create a trace destination.
   *
   * THE HEADER VALUES BECOME VISIBLE TO WHATEVER CARRIES THIS CALL. They are in
   * the request body, so they pass through whatever process, log, shell history
   * or transcript the call is made from. Prefer reading them from a file, an
   * environment variable, or stdin rather than pasting them into an argument.
   *
   * `includeContent` defaults to false, and leaving it there is the safe
   * reading: prompts, outputs, tool arguments and screenshots are redacted
   * unless a human decides this vendor should hold them.
   *
   * Omitting `projectIds` means every project in the organization, present and
   * future — which is usually what an org-wide destination wants.
   */
  createTraceDestination(
    params: {
      organizationId: string;
      name: string;
      endpointUrl: string;
      headers?: Record<string, string>;
      resourceAttributes?: Record<string, string>;
      sourceTypes?: Array<
        "eval" | "scenario" | "study" | "swarm" | "direct" | "event"
      >;
      includeContent?: boolean;
      projectIds?: string[];
      compression?: "gzip" | "none";
      preset?: string;
      enabled?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformTraceDestination> {
    const { organizationId, ...body } = params;
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(organizationId)}/trace-destinations`,
      { body },
      options
    );
  }

  /**
   * Edit a trace destination.
   *
   * `headers` REPLACES the whole set; omitting it leaves the stored one alone.
   * There is no way to edit one header in place, because a partial update would
   * have to read the stored values to merge them and nothing may read them but
   * the sender. A rotated credential takes effect within about a minute — the
   * drain re-reads the destination before every POST.
   *
   * `allProjects: true` is the explicit way back to "every project".
   * `projectIds: []` cannot mean it: an empty allowlist is a destination that
   * matches nothing, and the two must not be spelled the same.
   */
  updateTraceDestination(
    params: {
      organizationId: string;
      destinationId: string;
      name?: string;
      endpointUrl?: string;
      headers?: Record<string, string>;
      resourceAttributes?: Record<string, string>;
      sourceTypes?: Array<
        "eval" | "scenario" | "study" | "swarm" | "direct" | "event"
      >;
      includeContent?: boolean;
      projectIds?: string[];
      allProjects?: boolean;
      compression?: "gzip" | "none";
      preset?: string;
      enabled?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformTraceDestination> {
    const { organizationId, destinationId, ...body } = params;
    return this.request(
      "PATCH",
      `/organizations/${encodeURIComponent(
        organizationId
      )}/trace-destinations/${encodeURIComponent(destinationId)}`,
      { body },
      options
    );
  }

  /**
   * Delete a trace destination. Streaming stops and anything queued is
   * discarded; traces already delivered stay in the vendor's system.
   */
  deleteTraceDestination(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformTraceDestinationDeleted> {
    return this.request(
      "DELETE",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(params.destinationId)}`,
      {},
      options
    );
  }

  /**
   * Send one synthetic span, to prove the endpoint and credentials work.
   *
   * Returns as soon as the send is SCHEDULED — the send itself is a round trip
   * to a third party. Read the outcome from the destination's `lastTest`.
   */
  testTraceDestination(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformTraceDestinationTestScheduled> {
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(params.destinationId)}/test`,
      {},
      options
    );
  }

  /**
   * Pause a destination. NOTHING IS QUEUED while it is paused — the window is
   * a gap, not a backlog, and only a backfill can fill it afterwards.
   */
  pauseTraceDestination(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformTraceDestination> {
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(params.destinationId)}/pause`,
      {},
      options
    );
  }

  /**
   * Resume a destination, whether it was paused by hand or by a failure.
   *
   * The response carries `pausedSince` so a caller can size the gap and decide
   * whether to backfill it.
   */
  resumeTraceDestination(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformTraceDestinationResumed> {
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(params.destinationId)}/resume`,
      {},
      options
    );
  }

  /**
   * Replay a window of history into a destination.
   *
   * Refused while the destination is paused or disabled: enqueue skips both, so
   * a backfill against one would scan the whole window and queue nothing.
   * `days` outside 1-30 is REFUSED, not clamped — the operation's schema
   * rejects it before the request is sent, so 40 is an error rather than 30.
   */
  backfillTraceDestination(
    params: { organizationId: string; destinationId: string; days: number },
    options?: RequestOptions
  ): Promise<PlatformTraceDestinationBackfillJob> {
    const { organizationId, destinationId, ...body } = params;
    return this.request(
      "POST",
      `/organizations/${encodeURIComponent(
        organizationId
      )}/trace-destinations/${encodeURIComponent(destinationId)}/backfills`,
      { body },
      options
    );
  }

  /** The 20 most recent backfills for a destination, newest first. */
  listTraceDestinationBackfills(
    params: { organizationId: string; destinationId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformTraceDestinationBackfillJob>> {
    return this.request(
      "GET",
      `/organizations/${encodeURIComponent(
        params.organizationId
      )}/trace-destinations/${encodeURIComponent(
        params.destinationId
      )}/backfills`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link getGoal}. Calls the deprecated `/journey` route.
   */
  getJourney(
    params: { projectId: string; journeyId: string },
    options?: RequestOptions
  ): Promise<PlatformJourney> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journeys/${encodeURIComponent(params.journeyId)}`,
      {},
      options
    );
  }

  /** IDEMPOTENT ON `options.idempotencyKey`. */
  /**
   * @deprecated Use {@link createGoal}. Calls the deprecated `/journey` route.
   */
  createJourney(
    params: {
      projectId: string;
      goal: string;
      personaId: string;
      sessionsPerTarget: number;
      maxTurns: number;
      setupWrites?: boolean;
      name?: string;
      swarmId?: string;
      environmentIds?: string[];
      serverAttachmentId?: string;
      hostIds?: string[];
    },
    options?: RequestOptions
  ): Promise<PlatformJourney> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/journeys`,
      { body },
      options
    );
  }

  /**
   * `null` CLEARS a field; omitting it leaves it alone. That tri-state is the
   * only way to say "stop fanning this journey out across environments".
   *
   * `sessionsPerTarget` and `maxTurns` must move together — they are one
   * config object upstream, so a partial update would need a read-modify-write
   * that could silently clobber a concurrent edit.
   *
   * @deprecated Use {@link updateGoal}. Calls the deprecated `/journey` route.
   */
  updateJourney(
    params: {
      projectId: string;
      journeyId: string;
      name?: string;
      goal?: string;
      environmentIds?: string[] | null;
      serverAttachmentId?: string | null;
      hostIds?: string[];
      sessionsPerTarget?: number;
      maxTurns?: number;
      setupWrites?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformJourney> {
    const { projectId, journeyId, ...body } = params;
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(projectId)}/journeys/${encodeURIComponent(
        journeyId
      )}`,
      { body },
      options
    );
  }

  /**
   * ARCHIVES the journey. Its runs, sessions and scorecards stay readable —
   * deleting the results of work that already happened is not what anyone
   * means by removing a journey from their list.
   *
   * @deprecated Use {@link archiveGoal}. Calls the deprecated `/journey` route.
   */
  archiveJourney(
    params: { projectId: string; journeyId: string },
    options?: RequestOptions
  ): Promise<PlatformJourneyArchived> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journeys/${encodeURIComponent(params.journeyId)}`,
      {},
      options
    );
  }

  listSwarms(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformSwarm>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/swarms`,
      {},
      options
    );
  }

  getSwarm(
    params: { projectId: string; swarmId: string },
    options?: RequestOptions
  ): Promise<PlatformSwarm> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/swarms/${encodeURIComponent(params.swarmId)}`,
      {},
      options
    );
  }

  /**
   * IDEMPOTENT ON `options.idempotencyKey`.
   *
   * `iterations` is the per-target session count. The route also accepts the
   * pre-rename `sessionsPerTarget` — this method sends the canonical one.
   */
  createSwarm(
    params: {
      projectId: string;
      name: string;
      iterations: number;
      maxTurns: number;
      setupWrites?: boolean;
      description?: string;
      environmentIds?: string[];
    },
    options?: RequestOptions
  ): Promise<PlatformSwarm> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/swarms`,
      { body },
      options
    );
  }

  updateSwarm(
    params: {
      projectId: string;
      swarmId: string;
      name?: string;
      description?: string | null;
      environmentIds?: string[] | null;
      iterations?: number;
      maxTurns?: number;
      setupWrites?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformSwarm> {
    const { projectId, swarmId, ...body } = params;
    return this.request(
      "PATCH",
      `/projects/${encodeURIComponent(projectId)}/swarms/${encodeURIComponent(
        swarmId
      )}`,
      { body },
      options
    );
  }

  /**
   * ARCHIVES the container. Goals authored under it keep working and keep
   * their `swarmId` — the reference is authoring provenance, not ownership.
   */
  archiveSwarm(
    params: { projectId: string; swarmId: string },
    options?: RequestOptions
  ): Promise<PlatformSwarmArchived> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/swarms/${encodeURIComponent(params.swarmId)}`,
      {},
      options
    );
  }

  /**
   * Draft personas with an LLM. NOTHING IS SAVED — feed what you want to keep
   * to `createPersona`. That is also why there is no idempotency key: a call
   * with no effect has no duplicate to prevent, and offering one would imply
   * the drafts are stable across retries, which they are not.
   *
   * Exactly one grounding source: `serverAttachmentId` or `environmentId`.
   */
  generatePersonas(
    params: {
      projectId: string;
      serverAttachmentId?: string;
      environmentId?: string;
      journeyCount?: number;
      personaCount?: number;
      description?: string;
      existingPersonas?: Array<{ name: string; role: string }>;
      /** Search the product's public docs first; waits at least 200 s. */
      searchDocs?: boolean;
    },
    options?: RequestOptions
  ): Promise<PlatformGenerationDrafts> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/personas/generate`,
      { body, ...docsSearchWait(params.searchDocs) },
      options
    );
  }

  /**
   * Draft journeys for a persona. The persona is passed BY VALUE, not by id:
   * the create flow drafts a persona and its journeys before either exists,
   * so requiring a saved persona would force you to keep a draft you may
   * discard. Nothing is saved here either.
   *
   * @deprecated Use {@link generateGoals}. Calls the deprecated `/journey` route.
   */
  generateJourneys(
    params: {
      projectId: string;
      persona: { name: string; role: string; notes?: string };
      serverAttachmentId?: string;
      environmentId?: string;
      journeyCount?: number;
      description?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformGenerationDrafts> {
    const { projectId, ...body } = params;
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/journeys/generate`,
      { body },
      options
    );
  }

  // ── Swarm insights ──────────────────────────────────────────────────────
  //
  // Three different kinds of evidence, deliberately not merged into one run
  // payload. The scorecard is deterministic and free; findings aggregate it
  // across waves; wave insights are LLM prose that SPENDS against the org's
  // shared daily ledger. Reach for the scorecard first — it is usually the
  // whole answer.

  getSwarmOverview(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformSwarmOverview> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/goals-overview`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link getGoalRunScorecard}. Calls the deprecated `/journey` route.
   */
  getJourneyRunScorecard(
    params: { projectId: string; runId: string },
    options?: RequestOptions
  ): Promise<PlatformRunScorecard> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/journey-runs/${encodeURIComponent(params.runId)}/scorecard`,
      {},
      options
    );
  }

  listSwarmFindings(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformSwarmFinding>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/goal-findings`,
      {},
      options
    );
  }

  dismissSwarmFinding(
    params: { projectId: string; findingId: string },
    options?: RequestOptions
  ): Promise<PlatformFindingDismissed> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-findings/${encodeURIComponent(params.findingId)}/dismiss`,
      {},
      options
    );
  }

  undismissSwarmFinding(
    params: { projectId: string; findingId: string },
    options?: RequestOptions
  ): Promise<PlatformFindingDismissed> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/goal-findings/${encodeURIComponent(params.findingId)}/undismiss`,
      {},
      options
    );
  }

  getSwarmRunInsights(
    params: { projectId: string; swarmRunId: string },
    options?: RequestOptions
  ): Promise<PlatformSwarmRunInsights> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/swarm-runs/${encodeURIComponent(params.swarmRunId)}/insights`,
      {},
      options
    );
  }

  /**
   * Request an LLM pass over a swarm run. Answers **202** — generation is
   * scheduled, not done; poll `getSwarmRunInsights`.
   *
   * SPENDS against the org's `insightsPerDay` ledger, which is SHARED with
   * user-testing window insights. `force` regenerates over a swarm run that
   * already has insights and spends again; the usual reason to reach for it is
   * a caller that did not poll.
   */
  requestSwarmRunInsights(
    params: { projectId: string; swarmRunId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformSwarmRunInsightsRequested> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/swarm-runs/${encodeURIComponent(params.swarmRunId)}/insights`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  /**
   * Cancel an in-flight generation. The recovery path when a request was made
   * by mistake or its runner went silent — without it a swarm run stuck
   * `pending` can only be re-requested with `force`, which spends again.
   */
  cancelSwarmRunInsights(
    params: { projectId: string; swarmRunId: string },
    options?: RequestOptions
  ): Promise<PlatformSwarmRunInsightsCanceled> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/swarm-runs/${encodeURIComponent(params.swarmRunId)}/insights`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link getSwarmRunInsights}. Calls the deprecated `/waves`
   * route, which answers with `waveId`.
   */
  getWaveInsights(
    params: { projectId: string; waveId: string },
    options?: RequestOptions
  ): Promise<PlatformWaveInsights> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/waves/${encodeURIComponent(params.waveId)}/insights`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link requestSwarmRunInsights}. Calls the deprecated
   * `/waves` route.
   */
  requestWaveInsights(
    params: { projectId: string; waveId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformWaveInsightsRequested> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/waves/${encodeURIComponent(params.waveId)}/insights`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  /**
   * @deprecated Use {@link cancelSwarmRunInsights}. Calls the deprecated
   * `/waves` route.
   */
  cancelWaveInsights(
    params: { projectId: string; waveId: string },
    options?: RequestOptions
  ): Promise<PlatformWaveInsightsCanceled> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/waves/${encodeURIComponent(params.waveId)}/insights`,
      {},
      options
    );
  }

  /**
   * What this caller may do in the project — role, beta-gate state, plan
   * limits, and the derived booleans to branch on.
   *
   * Ask this BEFORE planning work on a static surface (MCP catalog, CLI, agent
   * registry), none of which can advertise a per-organization beta. It is
   * descriptive: the write paths enforce independently, so a stale answer
   * costs a clean 403 rather than an incorrect success.
   */
  getCapabilities(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformCapabilities> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/capabilities`,
      {},
      options
    );
  }

  // ── Scenarios (user testing) ────────────────────────────────────────────
  //
  // Both require project ADMIN. Publishing is additionally behind the
  // `sandboxes-enabled` beta flag; UNPUBLISHING deliberately is not, so an org
  // that loses the flag can still take a live scenario down.

  /**
   * `name`, `description` and `mode` are CREATE-TIME overrides applied in the
   * same call, so the scenario is never briefly live in a wider mode than the
   * caller asked for. They are ignored on a republish (the response says
   * `overridesIgnored: true`) — changing an existing scenario is
   * `updateUserTestingScenario`.
   */
  /** @deprecated Use {@link publishStudy}. Calls the deprecated `/scenario` alias. */
  publishScenario(
    params: {
      projectId: string;
      environmentId: string;
      name?: string;
      description?: string;
      mode?: "project_members" | "invited_only" | "anyone_with_link";
    },
    options?: RequestOptions
  ): Promise<PlatformScenario> {
    const { projectId, environmentId } = params;
    // Explicit picks, not a rest spread: TypeScript's structural typing lets a
    // wider object through, and the route's schema is strict — an unknown key
    // forwarded here turns a valid publish into a 400.
    const body = Object.fromEntries(
      Object.entries({
        name: params.name,
        description: params.description,
        mode: params.mode,
      }).filter(([, value]) => value !== undefined)
    );
    return this.request(
      "PUT",
      `/projects/${encodeURIComponent(
        projectId
      )}/environments/${encodeURIComponent(environmentId)}/scenario`,
      // Bodyless when there is nothing to send — the common case, and what
      // existing callers already put on the wire.
      Object.keys(body).length > 0 ? { body } : {},
      options
    );
  }

  /** @deprecated Use {@link unpublishStudy}. Calls the deprecated `/scenario` alias. */
  unpublishScenario(
    params: { projectId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<PlatformScenarioDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/scenario`,
      {},
      options
    );
  }

  // ── Studies ─────────────────────────────────────────────────────────────
  //
  // A **study** is the product noun: one project environment published for
  // outside testers. `publishStudy` creates one (keyed by environment, because
  // the study does not exist yet); everything else here is keyed by the study.
  //
  // The `listScenarios`/`getScenario` reads above and the `*UserTestingScenario`
  // methods below are DEPRECATED compatibility delegates. They keep calling the
  // old routes and keep returning the old shapes, so existing callers are
  // unaffected. They are not wrappers over these — the two surfaces spell their
  // ids differently and the old detail read carries strictly less.
  //
  // AUTHORIZATION DIFFERS from the rest of this client: these gate on the
  // WORKSPACE role rather than the project role, and workspace MEMBERSHIP is
  // enough for most of them — mode changes, renames, member edits and link
  // rotation included. Only guest execution and rebinding need project ADMIN.
  // A legacy workspace with no organization hard-denies delegated (`sk_`)
  // callers entirely — a documented limitation, not a bug you can grant your
  // way out of.

  listStudies(
    params: { projectId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformStudySummary>> {
    return this.request(
      "GET",
      `/projects/${encodeURIComponent(params.projectId)}/studies`,
      {},
      options
    );
  }

  /**
   * One study's full read: execution settings, the environment it publishes,
   * and the insights envelope.
   *
   * `environmentId` and `insights` are OPTIONAL because they depend on the
   * CALLER, not on the study. Both are gated on workspace membership while the
   * study itself is visible more widely, so a share-link guest — and any server
   * predating the envelope — gets the settings without them rather than an
   * error. Treat an absent `insights` as `not_available`, never as "no
   * findings".
   */
  getStudy(
    params: { projectId: string; studyId: string },
    options?: RequestOptions
  ): Promise<PlatformStudyDetail> {
    return this.request(
      "GET",
      this.studyPath(params.projectId, params.studyId),
      {},
      options
    );
  }

  /**
   * Publish an environment as a study.
   *
   * `name`, `description` and `mode` are CREATE-TIME overrides applied in the
   * same call, so the study is never briefly live in a wider mode than you
   * asked for. They are ignored on a republish (the response says
   * `overridesIgnored: true`), because re-applying `mode` would let a routine
   * idempotent publish widen a study someone had narrowed by hand.
   */
  publishStudy(
    params: {
      projectId: string;
      environmentId: string;
      name?: string;
      description?: string;
      mode?: "project_members" | "invited_only" | "anyone_with_link";
    },
    options?: RequestOptions
  ): Promise<PlatformStudy> {
    const { projectId, environmentId } = params;
    // Explicit picks, not a rest spread: TypeScript's structural typing lets a
    // wider object through, and the route's schema is strict — an unknown key
    // forwarded here turns a valid publish into a 400.
    const body = Object.fromEntries(
      Object.entries({
        name: params.name,
        description: params.description,
        mode: params.mode,
      }).filter(([, value]) => value !== undefined)
    );
    return this.request(
      "PUT",
      `/projects/${encodeURIComponent(
        projectId
      )}/environments/${encodeURIComponent(environmentId)}/study`,
      // Bodyless when there is nothing to send — the common case.
      Object.keys(body).length > 0 ? { body } : {},
      options
    );
  }

  /**
   * `studyId` names WHICH study to take down. An environment may back several
   * and the route refuses to guess between them, so it is required once one
   * does — and omitting it is the whole contract while it backs a single
   * study, which is the common case.
   *
   * The pre-rename `?scenarioId=` is still read by the route, but this method
   * sends the canonical spelling.
   */
  unpublishStudy(
    params: { projectId: string; environmentId: string; studyId?: string },
    options?: RequestOptions
  ): Promise<PlatformStudyDeleted> {
    return this.request(
      "DELETE",
      `/projects/${encodeURIComponent(
        params.projectId
      )}/environments/${encodeURIComponent(params.environmentId)}/study`,
      params.studyId ? { query: { studyId: params.studyId } } : {},
      options
    );
  }

  /**
   * Edit a study. SINGLE-CONCERN: send `mode` on its own, or `name` and
   * `description` together — never both. Identity and exposure are separate
   * mutations upstream, so a mixed request would have to apply them in
   * sequence, and a failure between the two leaves the study half-updated on
   * the half that decides who can reach it.
   */
  updateStudy(
    params: {
      projectId: string;
      studyId: string;
      name?: string;
      description?: string;
      mode?: "project_members" | "invited_only" | "anyone_with_link";
    },
    options?: RequestOptions
  ): Promise<PlatformStudyUpdated> {
    const { projectId, studyId, ...body } = params;
    return this.request(
      "PATCH",
      this.studyPath(projectId, studyId),
      { body },
      options
    );
  }

  /** Session SUMMARIES. Transcripts are a separate, explicit read. */
  listStudySessions(
    params: {
      projectId: string;
      studyId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformStudySession>> {
    return this.request(
      "GET",
      `${this.studyPath(params.projectId, params.studyId)}/sessions`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * One session's transcript, PAGED and projected to role + text + timing.
   *
   * These are real people's conversations with your product. The API never
   * hands back the stored blob URL, so a caller cannot pass "read this
   * transcript" onward as an unrevocable capability.
   */
  getStudySession(
    params: {
      projectId: string;
      studyId: string;
      sessionId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformStudySessionDetail> {
    return this.request(
      "GET",
      `${this.studyPath(
        params.projectId,
        params.studyId
      )}/sessions/${encodeURIComponent(params.sessionId)}`,
      { query: pageQuery(params) },
      options
    );
  }

  getStudyMetrics(
    params: { projectId: string; studyId: string; population?: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.studyPath(params.projectId, params.studyId)}/metrics`,
      {
        query: params.population ? { population: params.population } : {},
      },
      options
    );
  }

  /**
   * Usage breakdown. Read `scan.truncated` before quoting any rate from this:
   * true means the rates were computed over the most recent N sessions rather
   * than all of them, and dropping the flag turns a conditional statistic into
   * an unconditional claim.
   */
  getStudyUsage(
    params: { projectId: string; studyId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.studyPath(params.projectId, params.studyId)}/usage`,
      {},
      options
    );
  }

  listStudyFindings(
    params: { projectId: string; studyId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<Record<string, unknown>>> {
    return this.request(
      "GET",
      `${this.studyPath(params.projectId, params.studyId)}/findings`,
      {},
      options
    );
  }

  /** Also how you learn the CURRENT window id, which the insights read takes. */
  getStudySignals(
    params: { projectId: string; studyId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.studyPath(params.projectId, params.studyId)}/signals`,
      {},
      options
    );
  }

  getStudyInsights(
    params: { projectId: string; studyId: string; windowId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.studyPath(
        params.projectId,
        params.studyId
      )}/windows/${encodeURIComponent(params.windowId)}/insights`,
      {},
      options
    );
  }

  /**
   * Ask a model to analyze the study's current window. **202** — scheduled,
   * not done. SPENDS against the organization's daily insights budget, which
   * is SHARED with swarm-run insights.
   */
  requestStudyInsights(
    params: { projectId: string; studyId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformStudyInsightsRequested> {
    return this.request(
      "POST",
      `${this.studyPath(params.projectId, params.studyId)}/insights`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  cancelStudyInsights(
    params: { projectId: string; studyId: string; windowId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "DELETE",
      `${this.studyPath(params.projectId, params.studyId)}/insights`,
      { body: { windowId: params.windowId } },
      options
    );
  }

  dismissStudyFinding(
    params: { projectId: string; studyId: string; findingId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.studyFindingAction(params, "dismiss", options);
  }

  undismissStudyFinding(
    params: { projectId: string; studyId: string; findingId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.studyFindingAction(params, "undismiss", options);
  }

  /**
   * Replace the guest-execution caps.
   *
   * A full replacement, not a patch: these only mean something as a SET, and
   * raising one while leaving a stale sibling behind produces a combination
   * nobody chose. Project ADMIN.
   */
  setStudyGuestExecution(
    params: {
      projectId: string;
      studyId: string;
      guestExecution: PlatformGuestExecution;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "PUT",
      `${this.studyPath(params.projectId, params.studyId)}/guest-execution`,
      { body: params.guestExecution },
      options
    );
  }

  /**
   * Rotate the share link. DESTRUCTIVE and immediate: the old link stops
   * working and every session on it dies. There is no rotating back.
   */
  rotateStudyLink(
    params: { projectId: string; studyId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.studyPath(params.projectId, params.studyId)}/rotate-link`,
      {},
      options
    );
  }

  /** Upsert by email, so re-inviting someone is not an error. */
  upsertStudyMember(
    params: {
      projectId: string;
      studyId: string;
      email: string;
      sendInviteEmail?: boolean;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    const { projectId, studyId, ...body } = params;
    return this.request(
      "PUT",
      `${this.studyPath(projectId, studyId)}/members`,
      { body },
      options
    );
  }

  removeStudyMember(
    params: { projectId: string; studyId: string; member: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "DELETE",
      `${this.studyPath(
        params.projectId,
        params.studyId
      )}/members/${encodeURIComponent(params.member)}`,
      {},
      options
    );
  }

  /**
   * Point a study at a DIFFERENT environment, keeping its link, members and
   * session history. The alternative — unpublish and republish — mints a new
   * link, which means re-sharing it with everyone who had the old one.
   */
  rebindStudy(
    params: { projectId: string; studyId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.studyPath(params.projectId, params.studyId)}/rebind`,
      { body: { environmentId: params.environmentId } },
      options
    );
  }

  private studyPath(projectId: string, studyId: string): string {
    return `/projects/${encodeURIComponent(
      projectId
    )}/studies/${encodeURIComponent(studyId)}`;
  }

  private studyFindingAction(
    params: { projectId: string; studyId: string; findingId: string },
    action: "dismiss" | "undismiss",
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.studyPath(
        params.projectId,
        params.studyId
      )}/findings/${encodeURIComponent(params.findingId)}/${action}`,
      {},
      options
    );
  }

  // ── User testing (deprecated compatibility methods) ─────────────────────
  //
  // Superseded by the `*Study*` methods above. Kept calling the old
  // `/user-testing/scenarios` routes with their old `scenarioId` spelling, so
  // an embedder holding a reference to one is unaffected. Deleted at GA.
  //
  // What a published scenario produced, and who may reach it. `publishScenario`
  // above creates one (keyed by environment, because the scenario does not
  // exist yet); everything here is keyed by the scenario.
  //
  // AUTHORIZATION DIFFERS from the rest of this client: these gate on the
  // WORKSPACE role rather than the project role, and workspace MEMBERSHIP is
  // enough for most of them — mode changes, renames, member edits and link
  // rotation included. Only guest execution and rebinding need project
  // ADMIN. A legacy
  // workspace with no organization hard-denies delegated (`sk_`) callers
  // entirely — a documented limitation, not a bug you can grant your way out
  // of.

  /**
   * Publish an environment as a scenario.
   *
   * `name`, `description` and `mode` are CREATE-TIME overrides applied in the
   * same call, so the scenario is never briefly live in a wider mode than you
   * asked for. They are ignored on a republish (the response says
   * `overridesIgnored: true`), because re-applying `mode` would let a routine
   * idempotent publish widen a scenario someone had narrowed by hand.
   */
  /** @deprecated Use {@link publishStudy}. A duplicate of `publishScenario`. */
  publishUserTestingScenario(
    params: {
      projectId: string;
      environmentId: string;
      name?: string;
      description?: string;
      mode?: "project_members" | "invited_only" | "anyone_with_link";
    },
    options?: RequestOptions
  ): Promise<PlatformScenario> {
    const { projectId, environmentId, ...body } = params;
    return this.request(
      "PUT",
      `/projects/${encodeURIComponent(
        projectId
      )}/environments/${encodeURIComponent(environmentId)}/scenario`,
      { body },
      options
    );
  }

  /**
   * Scenario detail, with the common insights envelope when the caller may
   * have it. `insights` is OPTIONAL: the envelope is gated on workspace
   * membership while the scenario is visible more widely, so a
   * lower-privilege viewer — and any server predating the envelope — gets the
   * scenario without it rather than an error. Treat absence as
   * `not_available`, never as "no findings".
   *
   * @deprecated Use {@link getStudy}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingScenario(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<PlatformUserTestingScenarioDetail> {
    return this.request(
      "GET",
      this.userTestingPath(params.projectId, params.scenarioId),
      {},
      options
    );
  }

  /**
   * Edit a scenario. SINGLE-CONCERN: send `mode` on its own, or `name` and
   * `description` together — never both. Identity and exposure are separate
   * mutations upstream, so a mixed request would have to apply them in
   * sequence, and a failure between the two leaves the scenario half-updated
   * on the half that decides who can reach it.
   *
   * @deprecated Use {@link updateStudy}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  updateUserTestingScenario(
    params: {
      projectId: string;
      scenarioId: string;
      name?: string;
      description?: string;
      mode?: "project_members" | "invited_only" | "anyone_with_link";
    },
    options?: RequestOptions
  ): Promise<PlatformUserTestingScenario> {
    const { projectId, scenarioId, ...body } = params;
    return this.request(
      "PATCH",
      this.userTestingPath(projectId, scenarioId),
      { body },
      options
    );
  }

  /** Session SUMMARIES. Transcripts are a separate, explicit read. */
  /**
   * @deprecated Use {@link listStudySessions}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  listUserTestingSessions(
    params: {
      projectId: string;
      scenarioId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformUserTestingSession>> {
    return this.request(
      "GET",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/sessions`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * One session's transcript, PAGED and projected to role + text + timing.
   *
   * These are real people's conversations with your product. The API never
   * hands back the stored blob URL, so a caller cannot pass "read this
   * transcript" onward as an unrevocable capability.
   *
   * @deprecated Use {@link getStudySession}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingSession(
    params: {
      projectId: string;
      scenarioId: string;
      sessionId: string;
      cursor?: string;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformUserTestingSessionDetail> {
    return this.request(
      "GET",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/sessions/${encodeURIComponent(params.sessionId)}`,
      { query: pageQuery(params) },
      options
    );
  }

  /**
   * @deprecated Use {@link getStudyMetrics}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingMetrics(
    params: { projectId: string; scenarioId: string; population?: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/metrics`,
      {
        query: params.population ? { population: params.population } : {},
      },
      options
    );
  }

  /**
   * Usage breakdown. Read `scan.truncated` before quoting any rate from this:
   * true means the rates were computed over the most recent N sessions rather
   * than all of them, and dropping the flag turns a conditional statistic into
   * an unconditional claim.
   *
   * @deprecated Use {@link getStudyUsage}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingUsage(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/usage`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link listStudyFindings}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  listUserTestingFindings(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<PlatformPage<Record<string, unknown>>> {
    return this.request(
      "GET",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/findings`,
      {},
      options
    );
  }

  /** Also how you learn the CURRENT window id, which the insights read takes. */
  /**
   * @deprecated Use {@link getStudySignals}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingSignals(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/signals`,
      {},
      options
    );
  }

  /**
   * @deprecated Use {@link getStudyInsights}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  getUserTestingInsights(
    params: { projectId: string; scenarioId: string; windowId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/windows/${encodeURIComponent(params.windowId)}/insights`,
      {},
      options
    );
  }

  /**
   * Ask a model to analyze the scenario's current window. **202** — scheduled,
   * not done. SPENDS against the organization's daily insights budget, which
   * is SHARED with swarm wave insights.
   *
   * @deprecated Use {@link requestStudyInsights}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  requestUserTestingInsights(
    params: { projectId: string; scenarioId: string; force?: boolean },
    options?: RequestOptions
  ): Promise<PlatformUserTestingInsightsRequested> {
    return this.request(
      "POST",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/insights`,
      { body: params.force ? { force: true } : {} },
      options
    );
  }

  /**
   * @deprecated Use {@link cancelStudyInsights}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  cancelUserTestingInsights(
    params: { projectId: string; scenarioId: string; windowId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "DELETE",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/insights`,
      { body: { windowId: params.windowId } },
      options
    );
  }

  /**
   * @deprecated Use {@link dismissStudyFinding}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  dismissUserTestingFinding(
    params: { projectId: string; scenarioId: string; findingId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.userTestingFindingAction(params, "dismiss", options);
  }

  /**
   * @deprecated Use {@link undismissStudyFinding}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  undismissUserTestingFinding(
    params: { projectId: string; scenarioId: string; findingId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.userTestingFindingAction(params, "undismiss", options);
  }

  /**
   * Replace the guest-execution caps.
   *
   * A full replacement, not a patch: these only mean something as a SET, and
   * raising one while leaving a stale sibling behind produces a combination
   * nobody chose. Project ADMIN.
   *
   * @deprecated Use {@link setStudyGuestExecution}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  setUserTestingGuestExecution(
    params: {
      projectId: string;
      scenarioId: string;
      guestExecution: PlatformGuestExecution;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "PUT",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/guest-execution`,
      { body: params.guestExecution },
      options
    );
  }

  /**
   * Rotate the share link. DESTRUCTIVE and immediate: the old link stops
   * working and every session on it dies. There is no rotating back.
   *
   * @deprecated Use {@link rotateStudyLink}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  rotateUserTestingLink(
    params: { projectId: string; scenarioId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/rotate-link`,
      {},
      options
    );
  }

  /** Upsert by email, so re-inviting someone is not an error. */
  /**
   * @deprecated Use {@link upsertStudyMember}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  upsertUserTestingMember(
    params: {
      projectId: string;
      scenarioId: string;
      email: string;
      sendInviteEmail?: boolean;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    const { projectId, scenarioId, ...body } = params;
    return this.request(
      "PUT",
      `${this.userTestingPath(projectId, scenarioId)}/members`,
      { body },
      options
    );
  }

  /**
   * @deprecated Use {@link removeStudyMember}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  removeUserTestingMember(
    params: { projectId: string; scenarioId: string; member: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "DELETE",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/members/${encodeURIComponent(params.member)}`,
      {},
      options
    );
  }

  /**
   * Point a scenario at a DIFFERENT environment, keeping its link, members and
   * session history. The alternative — unpublish and republish — mints a new
   * link, which means re-sharing it with everyone who had the old one.
   *
   * @deprecated Use {@link rebindStudy}. Calls the deprecated `/user-testing/scenarios` alias.
   */
  rebindUserTestingScenario(
    params: { projectId: string; scenarioId: string; environmentId: string },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.userTestingPath(params.projectId, params.scenarioId)}/rebind`,
      { body: { environmentId: params.environmentId } },
      options
    );
  }

  private userTestingPath(projectId: string, scenarioId: string): string {
    return `/projects/${encodeURIComponent(
      projectId
    )}/user-testing/scenarios/${encodeURIComponent(scenarioId)}`;
  }

  private userTestingFindingAction(
    params: { projectId: string; scenarioId: string; findingId: string },
    action: "dismiss" | "undismiss",
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.userTestingPath(
        params.projectId,
        params.scenarioId
      )}/findings/${encodeURIComponent(params.findingId)}/${action}`,
      {},
      options
    );
  }

  private sharePath(
    projectId: string,
    resourceType: string,
    resourceId: string
  ): string {
    return `/projects/${encodeURIComponent(
      projectId
    )}/shares/${encodeURIComponent(
      storedNounValue(resourceType)
    )}/${encodeURIComponent(resourceId)}`;
  }

  getShareSettings(
    params: {
      projectId: string;
      resourceType: "scenario" | "study" | "conformanceRun" | "evalRun";
      resourceId: string;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "GET",
      this.sharePath(params.projectId, params.resourceType, params.resourceId),
      {},
      options
    );
  }

  setShareMode(
    params: {
      projectId: string;
      resourceType: "scenario" | "study" | "conformanceRun" | "evalRun";
      resourceId: string;
      mode: "project_members" | "invited_only" | "anyone_with_link";
      allowGuestAccess?: boolean;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    const { projectId, resourceType, resourceId, mode, allowGuestAccess } =
      params;
    return this.request(
      "PATCH",
      this.sharePath(projectId, resourceType, resourceId),
      {
        body: {
          mode,
          ...(allowGuestAccess !== undefined ? { allowGuestAccess } : {}),
        },
      },
      options
    );
  }

  /**
   * Rotate the share link. Immediate: holders of the old URL can no longer
   * redeem it. Agent-excluded; available on REST/CLI/MCP.
   */
  rotateShareLink(
    params: {
      projectId: string;
      resourceType: "scenario" | "study" | "conformanceRun" | "evalRun";
      resourceId: string;
    },
    options?: RequestOptions
  ): Promise<Record<string, unknown>> {
    return this.request(
      "POST",
      `${this.sharePath(
        params.projectId,
        params.resourceType,
        params.resourceId
      )}/rotate-link`,
      {},
      options
    );
  }

  private serverOp<T>(
    params: ServerScope & { body?: object },
    op: string,
    options?: RequestOptions
  ): Promise<T> {
    const path = `/projects/${encodeURIComponent(
      params.projectId
    )}/servers/${encodeURIComponent(params.serverId)}/${op}`;
    return this.request("POST", path, { body: params.body ?? {} }, options);
  }

  protected async request<T>(
    // PUT is here for idempotent creates — `publishScenario` is the first:
    // publishing an environment that is already published returns the existing
    // scenario rather than minting a second, which is PUT's semantics and not
    // POST's.
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    init: {
      query?: QueryParams;
      body?: unknown;
      /**
       * Send the declared launch context. Opt-in per call rather than global:
       * these headers describe a RUN's origin, and stamping them onto every
       * read and every unrelated write would put a claim on requests that
       * create nothing to claim.
       *
       * The one non-run caller is `sendFeedback`: a report is stored with the
       * client that filed it, as a label beside the verified attribution, and
       * this is the header that says which client that was.
       */
      declareLaunch?: boolean;
      /** Told a successful answer's status, for a route where it is the answer. */
      onStatus?: (status: number) => void;
      /** Wait at least this long for THIS request, whatever the client default. */
      minTimeoutMs?: number;
    },
    options?: RequestOptions
  ): Promise<T> {
    const timeoutMs = Math.max(this.timeoutMs, init.minTimeoutMs ?? 0);
    const timeout = { ms: timeoutMs, at: Date.now() + timeoutMs };
    const url = resolvePlatformRequestUrl(`${this.baseUrl}${path}`);
    for (const [name, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(name, String(value));
      }
    }

    // Spread FIRST: every assignment below is a contract header this client
    // owns, and each must survive whatever the caller supplied.
    const headers: Record<string, string> = {
      ...(this.extraHeaders ?? {}),
      authorization: `Bearer ${await getAuthBeforeDeadline(this.getAuth, path, timeout, options?.signal)}`,
    };
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (this.userAgent) {
      headers["user-agent"] = this.userAgent;
    }
    // On EVERY request, not only the eval ones: the server negotiates the
    // header app-wide and refuses an unknown value everywhere, so a client
    // that speaks 2 says so uniformly rather than per route. Vocabulary 1 is
    // the absence of the header, byte-for-byte today's contract, which is
    // why `1` sends nothing rather than "1".
    if (this.evalVocabulary === 2) {
      headers[EVAL_VOCABULARY_HEADER] = "2";
    } else {
      // Owned in both directions: an edge credential that injected the
      // header would make a vocabulary-1 body mean something else.
      delete headers[EVAL_VOCABULARY_HEADER];
    }
    // The noun-value negotiation, on the same terms and for the same reason.
    if (this.apiVocabulary === 2) {
      headers[API_VOCABULARY_HEADER] = "2";
    } else {
      delete headers[API_VOCABULARY_HEADER];
    }
    // This SDK's canonicalizer understands these host-config keys; a server
    // leaves them out of the configs it returns to a client that doesn't say so.
    headers[HOST_CONFIG_FEATURES_HEADER] = HOST_CONFIG_FEATURES;
    // After `extraHeaders`, like every other header this client owns: an edge
    // authenticator's credential must not be able to relabel a run's origin.
    if (this.clientHeaders) Object.assign(headers, this.clientHeaders);
    if (init.declareLaunch && this.launchHeaders) {
      Object.assign(headers, this.launchHeaders);
    }
    // Any DEFINED key goes out, even an empty one: a route that validates keys
    // strictly (`/feedback`) has to see a bad key to refuse it, and the lenient
    // routes already read an empty key as no key.
    if (options?.idempotencyKey !== undefined) {
      headers["idempotency-key"] = options.idempotencyKey;
    }

    // Serialized once, so a retry sends the same bytes under the same key,
    // and one deadline covers every try and every wait between them.
    const sent = {
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      onStatus: init.onStatus,
    };
    for (let retries = 0; ; retries += 1) {
      try {
        return await this.send<T>(
          method,
          url,
          path,
          headers,
          sent,
          timeout,
          options
        );
      } catch (error) {
        const waitMs =
          error instanceof PlatformApiError
            ? rateLimitRetryDelayMs(error, retries, this.rateLimitRetries)
            : undefined;
        if (
          waitMs === undefined ||
          !Number.isFinite(timeout.at) ||
          Date.now() + waitMs >= timeout.at
        ) {
          throw error;
        }
        await waitUnlessAborted(waitMs, options?.signal);
        // A timer can fire late, and no try starts once the deadline has passed.
        if (Date.now() >= timeout.at) throw error;
      }
    }
  }

  /** One try at a request `request` built: send it, read it, map a refusal. */
  private async send<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: URL,
    path: string,
    headers: Record<string, string>,
    init: { body?: string; onStatus?: (status: number) => void },
    timeout: { ms: number; at: number },
    options?: RequestOptions
  ): Promise<T> {
    const timeoutMs = timeout.ms;
    const controller = new AbortController();
    const externalSignal = options?.signal;
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }
    const timeoutHandle = setTimeout(
      () =>
        controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)),
      Math.max(0, timeout.at - Date.now())
    );

    // BOTH THE FETCH AND THE BODY READ ARE INSIDE THIS `try`, and that is the
    // point. Headers arriving is not the end of the request: a server can send
    // them and then stall the body indefinitely. Releasing the deadline and the
    // caller's signal at the end of the fetch — as this did — left
    // `response.text()` bounded by NOTHING. Not `timeoutMs`, which had just been
    // cleared; not the caller's abort, whose listener had just been removed. A
    // stalling server held the caller forever, and a Ctrl-C could not take it
    // back.
    let response: Response;
    let raw: string;
    try {
      externalSignal?.throwIfAborted();
      // Synchronous work, including serialization, can exhaust the budget
      // before the timer can run. A timed-out write must never be dispatched.
      if (Date.now() >= timeout.at) {
        throw new PlatformApiError(
          `Request to ${path} timed out after ${timeoutMs}ms`,
          "TIMEOUT",
          { status: 0, endpoint: path }
        );
      }
      try {
        response = await this.fetchFn(url, {
          method,
          headers,
          body: init.body,
          signal: controller.signal,
        });
      } catch (error) {
        if (externalSignal?.aborted) {
          // Caller-initiated abort: propagate, don't dress it up as an API error.
          throw error;
        }
        const aborted = controller.signal.aborted;
        throw new PlatformApiError(
          aborted
            ? `Request to ${path} timed out after ${timeoutMs}ms`
            : `Failed to reach the MCPJam API at ${url.origin}: ${errorMessage(
                error
              )}`,
          aborted ? "TIMEOUT" : "NETWORK_ERROR",
          { status: 0, endpoint: path, cause: error }
        );
      }

      try {
        raw = await response.text();
      } catch (error) {
        // Same taxonomy as the fetch arm above, for the same reasons: a caller's
        // abort is theirs to see, and our own deadline is a TIMEOUT rather than
        // an unexplained read failure. Reporting a stalled body as
        // INTERNAL_ERROR sends someone looking for a bug on our side.
        if (externalSignal?.aborted) throw error;
        if (controller.signal.aborted) {
          throw new PlatformApiError(
            `Request to ${path} timed out after ${timeoutMs}ms`,
            "TIMEOUT",
            { status: 0, endpoint: path, cause: error }
          );
        }
        throw new PlatformApiError(
          `Failed to read the MCPJam API response (${response.status}) for ${path}`,
          "INTERNAL_ERROR",
          {
            status: response.status,
            endpoint: path,
            cause: error,
            requestId: parseRequestId(response.headers.get("x-request-id")),
          }
        );
      }
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }

    let parsed: unknown;
    let parseError: unknown;
    if (raw.length > 0) {
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        parseError = error;
      }
    }

    if (!response.ok) {
      // Empty and non-JSON error bodies (bare 429s, proxy HTML) still map to
      // a PlatformApiError keyed off the status, with Retry-After preserved.
      throw this.toApiError(response, parsed, path);
    }

    if (parseError !== undefined) {
      throw new PlatformApiError(
        `The MCPJam API returned a non-JSON response (${response.status}) for ${path}`,
        "INTERNAL_ERROR",
        {
          status: response.status,
          endpoint: path,
          cause: parseError,
          requestId: parseRequestId(response.headers.get("x-request-id")),
        }
      );
    }

    init.onStatus?.(response.status);
    // Empty success bodies (204 / no content) resolve to undefined.
    return parsed as T;
  }

  private toApiError(
    response: Response,
    body: unknown,
    path: string
  ): PlatformApiError {
    const envelope =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as { code?: unknown; message?: unknown; details?: unknown })
        : undefined;
    // Track whether the server supplied a code. A status-derived 404 can mean
    // an undeployed route, while an envelope code identifies a missing
    // resource; callers need to distinguish those cases.
    const sentCode =
      typeof envelope?.code === "string" && envelope.code.length > 0
        ? envelope.code
        : undefined;
    const code = sentCode ?? fallbackCodeForStatus(response.status);
    const message =
      typeof envelope?.message === "string" && envelope.message.length > 0
        ? envelope.message
        : `Request to ${path} failed (${response.status})`;
    const details =
      envelope?.details &&
      typeof envelope.details === "object" &&
      !Array.isArray(envelope.details)
        ? (envelope.details as Record<string, unknown>)
        : undefined;

    return new PlatformApiError(message, code, {
      status: response.status,
      details,
      retryAfter: parseRetryAfter(response.headers.get("retry-after")),
      endpoint: path,
      codeSource: sentCode !== undefined ? "envelope" : "status",
      requestId: parseRequestId(response.headers.get("x-request-id")),
    });
  }
}

// Wire codes assumed when an error response carries no `{ code }` envelope
// (empty bodies, upstream proxy HTML). Statuses without an unambiguous v1
// code fall back to INTERNAL_ERROR.
const STATUS_FALLBACK_CODES: Record<number, string> = {
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  429: "RATE_LIMITED",
};

function fallbackCodeForStatus(status: number): string {
  return STATUS_FALLBACK_CODES[status] ?? "INTERNAL_ERROR";
}

function parseRetryAfter(
  header: string | null,
  now: number = Date.now()
): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }

  // RFC 9110 also allows an HTTP-date form.
  const retryAt = Date.parse(header);
  if (Number.isNaN(retryAt)) {
    return undefined;
  }
  return Math.max(0, Math.ceil((retryAt - now) / 1000));
}

// The shape the API itself mints and reflects (its request-log middleware
// accepts nothing else). Checked here too because the id is repeated to
// people and models and quoted in feedback reports: a value some proxy on
// the path wrote in a different shape is dropped rather than passed on.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function parseRequestId(header: string | null): string | undefined {
  return header && REQUEST_ID_PATTERN.test(header) ? header : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
