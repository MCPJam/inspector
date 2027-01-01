import type { RecordedAppTrace } from "../contract/recorded-app-trace.js";
import type { ClientActionReceipt } from "../contract/client-action-receipt.js";
import type { PlatformReadinessStartBody } from "./readiness-start-types.js";
export type {
  PlatformReadinessStartBody,
  PlatformReadinessLazyAuthProbe,
} from "./readiness-start-types.js";
import type { PlatformEvalRunAccount } from "./eval-run-account-types.js";
export type {
  PlatformEvalRunAccount,
  PlatformEvalRunAccountIdentity,
} from "./eval-run-account-types.js";
export type {
  PlatformConformanceCheck,
  PlatformConformanceReport,
  PlatformConformanceReportCheck,
  PlatformConformanceReportProfile,
  PlatformConformanceRun,
  PlatformConformanceAutofill,
  PlatformConformanceRunReceipt,
  PlatformConformanceRunReportSummary,
  PlatformConformanceSettingsSource,
  PlatformConformanceSuiteKind,
} from "./conformance-types.js";
export type {
  PlatformServerRevision,
  PlatformServerRevisionDiff,
  PlatformServerRevisionSource,
  PlatformServerRevisionSummary,
  PlatformServerRevisionTool,
} from "./server-revision-types.js";
import type {
  SwarmJourneyFinding,
  SwarmJourneyFindings,
  SwarmJourneyFindingsJob,
} from "../contract/swarm-finding.js";
export type PlatformSwarmJourneyFinding = SwarmJourneyFinding;
export type PlatformSwarmJourneyFindings = SwarmJourneyFindings;
export type PlatformSwarmJourneyFindingsJob = SwarmJourneyFindingsJob;
export type { SwarmJourneyFindingsJob };

import type {
  GoalJudgeResult,
  SwarmSessionVerdict,
  JourneyRunVerdictSummary,
  SwarmReport,
} from "../contract/index.js";
import type { CaseJudgeSettings } from "../contract/judge-settings.js";
import type { CreditRecovery } from "../contract/credit-recovery.js";
import type {
  CodeEvaluatorInput,
  SuiteGradingInput,
  SuiteScriptsInput,
} from "../contract/code-evaluators.js";
import type { PlatformGoalJudge } from "./goal-judge.js";
import type {
  PlatformFrozenGoal,
  PlatformGoalLineage,
} from "./goal-lineage.js";
export type {
  PlatformGoalJudge,
  PlatformGoalJudgeWrite,
} from "./goal-judge.js";
export type {
  PlatformFrozenGoal,
  PlatformFrozenGoalCriterion,
  PlatformGoalLineage,
  PlatformGoalLineageUpdate,
  PlatformGoalSource,
} from "./goal-lineage.js";
import type {
  JudgeRubric,
  JudgeEvidenceManifest,
} from "../contract/goal-completion.js";
import type {
  BrowserAgentCommand,
  BrowserAgentResult,
} from "./browser-agent-contract.js";
import type { PlatformBrowserToolPolicy } from "./browser-policy.js";
import type { PlatformSwarmOverviewSwarmRun } from "./swarm-run-read-types.js";
import type { PlatformSessionGoalScore } from "./swarm-run-judge-types.js";
import type { ExecutionRecord } from "../host-config/execution-record.js";
import type {
  ModelReasoningEffort,
  RequestedModelSelection,
} from "../host-config/model-selection.js";
import type {
  PlatformAnalysisRouting,
  PlatformFindingsJobStatus,
  PlatformReadinessObservationReason,
} from "./analysis-outcome-types.js";
export type {
  PlatformAnalysisRouting,
  PlatformFindingsJobStatus,
  PlatformReadinessObservationReason,
} from "./analysis-outcome-types.js";
import type { PlatformEvalFindingsView } from "./findings-view-types.js";
export type {
  PlatformEvalFindingsView,
  PlatformEvalFindingsViewStatus,
  PlatformFindingExplanation,
  PlatformFindingObservationOutcome,
  PlatformFindingOption,
  PlatformFindingOptionKind,
  PlatformFindingProblem,
} from "./findings-view-types.js";
export type { PlatformBrowserToolPolicy } from "./browser-policy.js";
export type PlatformSessionBrowserInput = {
  policy?: PlatformBrowserToolPolicy;
  profileId?: string;
};
export type PlatformBrowserScreenshot = {
  turnId?: string;
  toolCallId: string;
  toolName?: string;
  stepIndex: number;
  status?: "ready" | "not_captured" | "unavailable";
  url?: string;
  mediaType?: "image/png" | "image/jpeg";
  bytes?: number;
  ts?: number;
};
export type PlatformSessionBrowser = {
  browserSessionId: string;
  state: "active" | "sleeping" | "closed";
  policy?: PlatformBrowserToolPolicy;
  profileId?: string;
  bootId?: string;
  controlledBy?: "human" | null;
  box?: string | null;
  lastActiveAt?: number;
};
export type PlatformSessionBrowserOpened = {
  sessionId: string;
  chatSessionId: string;
  projectId: string;
  browser: PlatformSessionBrowser;
};
export type PlatformSessionBrowserCommand = BrowserAgentCommand;
export type PlatformSessionBrowserResult = BrowserAgentResult & {
  screenshots?: PlatformBrowserScreenshot[];
};
export type PlatformSessionBrowserTrace = {
  sessionId: string;
  chatSessionId: string;
  entries: Array<{
    commandId: string;
    seq: number;
    result?: PlatformSessionBrowserResult;
  }>;
  screenshots: PlatformBrowserScreenshot[];
};
export type PlatformSessionBrowserOperation =
  | "open"
  | "command"
  | "note"
  | "trace"
  | "artifact"
  | "close";
export interface PlatformSessionBrowserBodies {
  open: PlatformSessionBrowserInput;
  command: { command: BrowserAgentCommand; commandId?: string; tabId?: string };
  note: { text: string; commandId?: string };
  trace: { afterSeq?: number; limit?: number };
  artifact: { commandId: string };
  close: Record<string, never>;
}
export interface PlatformSessionBrowserResults {
  open: PlatformSessionBrowserOpened;
  command: PlatformSessionBrowserResult;
  note: PlatformSessionBrowserResult;
  trace: PlatformSessionBrowserTrace;
  artifact: { url: string; mediaType?: string };
  close: { ok: boolean };
}
export type PlatformSessionBrowserOperationResult =
  | PlatformSessionBrowserOpened
  | PlatformSessionBrowserResult
  | PlatformSessionBrowserTrace
  | { url: string; mediaType?: string }
  | { ok: boolean };
import type { CaseSource } from "../contract/case-source.js";
import type { InputAnswer } from "../contract/input-answers.js";
import type { ToolApproval } from "../contract/tool-approvals.js";
/**
 * Wire DTOs for the MCPJam Platform API (`/api/v1`).
 *
 * These mirror the public projections documented in the repo OpenAPI spec
 * (`docs/reference/openapi.json`) and emitted by the Convex catalog reads
 * (`mcpjam-backend/convex/publicApi/dtos.ts`). Write tolerant readers:
 * additive fields are non-breaking and must be ignored, never relied on
 * being absent.
 */
import type { PlatformPermalink } from "./permalinks.js";
import type { ServerDoctorResult } from "../server-doctor-core.js";
import type {
  EvaluationConfigSnapshot,
  ScoreResult,
} from "../contract/types.js";
import type {
  DescriptionExperimentReport,
  EvalRunDecisionSummary,
  EvalRunRouteFacts,
  EvalRunServerFactsV1,
  EvalStageAnalyticsV1,
  EvalSuiteFileCaseImport,
  EvalTrialFrictionSignals,
  SuspectedConditionVerdict,
  EvalVerdictDecision,
  FailureCategory,
  StageResultRow,
  SuiteGatePolicyV1,
  SuiteGateReportV1,
  UserValueStage,
} from "../contract/index.js";

/** `GET /projects/{p}/eval-runs/{runId}/gate` — the stored suite policy's answer. */
export type PlatformEvalRunGate = SuiteGateReportV1;

/**
 * Response of
 * `GET /projects/{p}/eval-runs/{runId}/decision-summary` — the canonical,
 * versioned run decision contract.
 *
 * An ALIAS, not a second declaration. The shape is owned by
 * `@mcpjam/sdk/contract` (`evalRunDecisionSummarySchema`), which is what makes
 * the API's response and a client-side assembly the same object rather than two
 * hand-mirrored descriptions of one; re-declaring it here as an interface would
 * recreate exactly the drift this lane removed.
 */
export type PlatformEvalRunDecisionSummary = EvalRunDecisionSummary;

/**
 * One item of
 * `GET /projects/{p}/eval-suites/{suiteId}/stage-analytics` — one RUN's
 * complete materialized stage-analytics document.
 *
 * An ALIAS, for the same reason the decision summary is one: the shape is owned
 * by `@mcpjam/sdk/contract` (`evalStageAnalyticsSchema`), and re-declaring it
 * here would produce two hand-mirrored descriptions of one contract that drift
 * the first time a field is added.
 *
 * Rates are NOT on this object. It carries counts, and every rate is derived by
 * the contract's own helpers (`measuredPassRate`, `measurementCoverageRate`,
 * `reachRate`, `latencyMeanMs`) so a zero denominator stays `notMeasured`
 * instead of becoming a `0%` nobody can act on.
 */
export type PlatformEvalStageAnalytics = EvalStageAnalyticsV1;

/**
 * Response of
 * `GET /projects/{p}/eval-runs/{runId}/route-facts` — one RUN's
 * materialized route-facts document.
 *
 * An ALIAS, for the same reason the decision summary and stage analytics
 * are aliases: the shape is owned by `@mcpjam/sdk/contract`
 * (`evalRunRouteFactsSchema`), and re-declaring it here would produce two
 * hand-mirrored descriptions of one contract that drift the first time a
 * field is added.
 */
export type PlatformEvalRouteFacts = EvalRunRouteFacts;

/**
 * Response of
 * `GET /projects/{p}/eval-runs/{runId}/server-facts` — one RUN's server-facts
 * document: what the snapshot it ran against looked like, and what the setup
 * phase observed.
 *
 * An ALIAS, same reasoning as the three above: the shape is owned by
 * `@mcpjam/sdk/contract` (`evalRunServerFactsSchema`).
 *
 * UNLIKE the others, this one is computed on read and therefore never
 * "absent" for a visible run: a run with no snapshot answers
 * `state: "unavailable"` with a reason, which is a measured fact about the run
 * rather than a missing document.
 */
export type PlatformEvalServerFacts = EvalRunServerFactsV1;

/**
 * Response of the description-experiment routes:
 * `POST /projects/{p}/eval-runs/{r}/description-experiments`,
 * `POST /projects/{p}/eval-description-experiments/{e}/start`,
 * `GET  /projects/{p}/eval-description-experiments/{e}`.
 *
 * The optional `report` is the SDK contract
 * (`descriptionExperimentReportSchema`). HTTP routes land in PR-E3; this
 * DTO is the client half so a later inspector can call them.
 */
export type PlatformEvalDescriptionExperimentStatus =
  | "proposing"
  | "proposed"
  | "launching"
  | "running"
  | "reporting"
  | "completed"
  | "failed"
  | "cancelled";

export interface PlatformEvalDescriptionExperimentProposal {
  description: string;
  proposalHash: string;
  modelUsed?: string;
  generatedAt?: number;
  promptVersion?: number;
  evidence?: {
    failedIterationIds?: string[];
    trialsRead?: number;
  };
}

export interface PlatformEvalDescriptionExperimentPlan {
  caseScope: "all" | "affected";
  repetitions?: number;
  plannedTrials?: number;
  maxTrials?: number;
  judgeAutoRun?: boolean;
  proposalUsdMicros?: number;
}

export interface PlatformEvalDescriptionExperiment {
  id: string;
  suiteId: string;
  sourceRunId: string;
  toolName: string;
  serverId?: string;
  originalDescription?: string;
  originalDescriptionHash?: string;
  affectedCaseIds?: string[];
  executionEngine?: string;
  status: PlatformEvalDescriptionExperimentStatus;
  errorCode?: string;
  proposal?: PlatformEvalDescriptionExperimentProposal;
  plan?: PlatformEvalDescriptionExperimentPlan;
  runGroupId?: string;
  arms?: { original?: string; rewrite?: string };
  reportVersion?: number;
  report?: DescriptionExperimentReport;
  reportSourceMaxUpdatedAt?: number;
}

/** Collection envelope: `nextCursor` is omitted on the last page. */
export type PlatformPage<TItem> = {
  items: TItem[];
  nextCursor?: string;
};

export interface PlatformMe {
  id: string;
  email: string;
  name: string;
  imageUrl: string | null;
  profilePictureUrl: string | null;
  plan: string | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/** What a platform-feedback report is about. */
export type PlatformFeedbackKind =
  | "bug"
  | "missing_capability"
  | "confusing"
  | "docs"
  | "other";

/**
 * `POST /feedback` body: a report about MCPJam itself, sent to the MCPJam
 * team (outside the caller's organization) and kept for 180 days.
 */
export interface PlatformFeedbackRequest {
  kind: PlatformFeedbackKind;
  /** One line, 1–200 characters after trimming. */
  summary: string;
  /**
   * What you were trying to accomplish, what you expected, and what blocked
   * you. At most 8000 characters. Never emailed; stored only in MCPJam's
   * database.
   */
  details?: string;
  /** The tool, CLI command or app page in use. At most 120 characters. */
  operation?: string;
  /** The failing call's `x-request-id`. At most 128 characters. */
  requestId?: string;
  /** The failing call's error code. At most 64 characters. */
  errorCode?: string;
  /** A project the caller can see; anything else is a 404. */
  projectId?: string;
}

/** `POST /feedback` → the receipt for a STORED report. */
export interface PlatformFeedbackReceipt {
  /** The stored report's id. */
  id: string;
  /** When the report was received, in epoch milliseconds. */
  receivedAt: number;
  /**
   * True when an identical report from the caller was already recorded in the
   * last 24 hours; `id` is that report.
   */
  duplicate: boolean;
}

/**
 * An organization the caller belongs to — the ids `list_projects` and
 * `create_project` take as `organizationId`.
 *
 * Deliberately thin. The backing query is the browser app shell's, so it
 * carries billing and Stripe fields this transport DTO drops: an organization
 * on the machine surfaces is a SCOPE (an id, a name, and enough context to
 * pick between two of them), not an account-management object.
 */
export interface PlatformOrganization {
  id: string;
  name: string;
  /** Billing plan slug (`free` / `team` / `enterprise`) when resolved. */
  plan: string | null;
  /** Caller's role in the organization (`owner` / `admin` / `member`). */
  myRole: string | null;
  /** Whether the caller created the organization. */
  isCreator: boolean;
  logoUrl: string | null;
  createdAt: number | null;
}

/** A hosted model catalog entry. Unknown additive fields are tolerated. */
export interface PlatformModel {
  id: string;
  name?: string;
  provider?: string;
  /**
   * The reasoning-effort levels this model accepts. Empty or absent means no
   * effort is offered for it (it takes none, or the catalog does not know) —
   * never guess a level for it.
   */
  supportedReasoningEfforts?: ModelReasoningEffort[];
  [field: string]: unknown;
}

export interface PlatformProject {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  organizationId: string | null;
  visibility: string | null;
  /** Caller's role on the project when the upstream query resolves one. */
  role?: string;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface PlatformCatalogOauthProbe {
  probedAt?: number;
  endpointUrl?: string;
  outcome?: string;
  supportsDcr?: boolean;
  supportsCimd?: boolean;
  authorizationServerUrl?: string;
}

/**
 * Scraped directory row — allowlisted; unknown upstream fields are dropped.
 *
 * The nullable fields match the wire: the backend DTO
 * (`mcpjam-backend/convex/publicApi/dtos.ts::toCatalogServerDto`) emits
 * `null` for an absent value on these, never omits them.
 */
export interface PlatformCatalogServer {
  id: string;
  source: string;
  serverName: string;
  displayName?: string;
  description?: string | null;
  rowType?: string;
  verifiedTier?: string | null;
  authPosture?: string | null;
  unavailableReason?: string | null;
  endpointKind?: string;
  remoteUrl?: string;
  remoteUrlOptions?: string[];
  remoteUrlRegex?: string;
  remoteUrlHint?: string;
  latestContentHash?: string | null;
  oauthProbe?: PlatformCatalogOauthProbe;
}

/**
 * The directory search page, plus the server's echo of which mode actually
 * ran: `"search"` when a non-blank `q` selected text search, `"browse"` for
 * the plain listing. Optional so a tolerant reader survives a backend that
 * predates the marker.
 */
export type PlatformDirectorySearchPage =
  PlatformPage<PlatformCatalogServer> & {
    mode?: "search" | "browse";
  };

export interface PlatformCatalogSourceStatus {
  source: string;
  lastSyncedAt?: number | null;
  liveCount?: number | null;
  upstreamFetchedAt?: number | null;
}

export interface PlatformRegistryServerTransport {
  transportType?: string;
  url?: string | null;
  useOAuth?: boolean;
  hasOAuthConfig?: boolean;
  oauthScopes?: string[];
}

export interface PlatformRegistryServer {
  id: string;
  scope: "global" | "organization";
  name: string;
  displayName?: string;
  description?: string | null;
  category?: string | null;
  tags?: string[];
  publisher?: string | null;
  status?: string;
  updatedAt?: number | null;
  transport?: PlatformRegistryServerTransport;
}

export interface PlatformRegistryConnection {
  id: string;
  kind: "registry" | "catalog";
  scope?: "global" | "organization";
  projectId: string | null;
  serverId: string;
  serverName?: string | null;
  registryServerId?: string;
  catalogServerId?: string;
  endpointUrl?: string;
  endpointKind?: string;
  connectedAt?: number | null;
}

export interface PlatformRegistryInstall {
  serverId: string;
  serverName: string;
  outcome: "created" | "reconnected";
}

export interface PlatformRegistryInstallNextSteps {
  connectionStatusOp: "get_project_server_connection_status";
  connectLinkUrl?: string;
  /**
   * Present when an OAuth install could not mint its browser connect-link.
   * The install itself succeeded; the caller starts connect_project_server
   * themselves instead of waiting for a link that is not coming.
   */
  connectLinkError?: string;
}

export interface PlatformRegistryInstallResult extends PlatformRegistryInstall {
  nextSteps: PlatformRegistryInstallNextSteps;
}

export interface PlatformProjectServer {
  id: string;
  projectId: string | null;
  name: string;
  enabled: boolean;
  transportType: string;
  /** Endpoint for HTTP-transport servers; null for stdio. */
  url: string | null;
  useOAuth: boolean;
  hasClientSecret: boolean;
  oauthScopes?: string[];
  createdAt: number | null;
  updatedAt: number | null;
}

/**
 * An immutable snapshot of a set of saved servers (the backend's standalone
 * `serverAttachment`). Pinning one on an environment is what keeps a run off
 * its host's live server list.
 */
export interface PlatformServerGroup {
  id: string;
  name: string;
  description: string | null;
  serverIds: string[];
  /** Display names hydrated by the backend; ids stay authoritative. */
  serverNames: string[];
  createdAt: number | null;
  updatedAt: number | null;
}

export interface PlatformEvalRunSummary {
  id: string | null;
  status: string | null;
  passRate: number | null;
  passed: number | null;
  failed: number | null;
  createdAt: number | null;
  /**
   * The run's VERDICT, as distinct from its lifecycle `status` — the same
   * field {@link PlatformEvalRun.result} carries, projected onto the
   * latest-run summary.
   *
   * Worth reading even though `passed`/`failed` are right here: under
   * `verdictPolicyVersion: 2` a run can finish `completed` and still be
   * `"inconclusive"`, and NO derivation over the counts can produce that. A
   * consumer that re-derives a verdict from `passed`/`failed` turns "we could
   * not measure this" into a pass or a failure the platform explicitly
   * declined to declare.
   *
   * Absent on API deployments that predate the field; `null` on a run that
   * predates it.
   */
  result?: string | null;
}

export interface PlatformEvalSuite {
  id: string;
  name: string | null;
  projectId: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  latestRun: PlatformEvalRunSummary | null;
  totals: { passed: number; failed: number; runs: number };
  passRateTrend: number[];
}

export interface PlatformChatSession {
  id: string;
  title: string | null;
  status: string | null;
  projectId: string | null;
  /** "private" | "project". */
  visibility: string | null;
  lastActivityAt: number | null;
  createdAt: number | null;
  isPinned?: boolean;
  isUnread?: boolean;
}

/**
 * Tool-effects policy for an agent Playground turn.
 *
 * `read_only` advertises only tools the server annotated
 * `annotations.readOnlyHint === true`; `auto` advertises everything the target
 * exposes and may therefore cause real external side effects through arbitrary
 * third-party tools. The hint is SERVER-ASSERTED, so `read_only` is a policy
 * the host applies, not a guarantee it can verify.
 */
export type PlatformToolMode = "read_only" | "auto";

/**
 * One place a bounded agent Playground payload holds less than the original.
 *
 * `path` is JSONPath-like and starts at a field of the object that carries
 * the list: `content[0].text`, `output.structuredContent.items`,
 * `input["a b"]`.
 */
export interface PlatformTruncatedField {
  path: string;
  /**
   * `length`: a string was shortened, and ends in `…[+N chars]`. `items`: an
   * array kept its first items and ends in an `…[+N items]` item (or, for a
   * payload whose keys alone are over the limit, an object kept its first
   * entries). `depth`: nesting, or a circular reference, became a marker
   * string.
   */
  reason: "length" | "items" | "depth";
  /** The string's length, or the item count, before the cut. */
  originalLength?: number;
}

/**
 * One tool call as the agent Playground reports it.
 *
 * `input`/`output` are the RAW wire values — scrubbed of protocol annotations
 * (`_meta`, `$`-prefixed keys) and bounded. Bounding keeps each value's JSON
 * type, so `output.isError` and every other field that survives still parse.
 * It is announced rather than silent because a shortened tool result an agent
 * believes is complete sends it debugging the wrong thing.
 */
export interface PlatformTurnToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  status: "ok" | "error";
  output?: unknown;
  errorMessage?: string;
  /** Set when part of `input` or `output` was cut; see `truncatedFields`. */
  truncated?: true;
  /** Each cut, with its path under `input` or `output`. */
  truncatedFields?: PlatformTruncatedField[];
}

/** One turn's execution trace, in the same span shape eval iterations use. */
export interface PlatformTurnTrace {
  turnId: string;
  spanCount: number;
  spans: unknown[];
}

/** Token usage for one turn. */
export interface PlatformTurnUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/**
 * The result of one agent Playground turn.
 *
 * `sessionId` is the ONE public id — pass it back to continue the
 * conversation, and to `getChatSession` / `getChatSessionTrace` to read what
 * happened. It is `null` only when the turn ran but its transcript did not
 * persist, which `persisted.outcome` reports: a caller must not treat that as
 * "nothing happened", because the turn already spent.
 */
export interface PlatformChatTurn {
  chatSessionId?: string;
  browser?: Partial<PlatformSessionBrowser> & {
    attached: boolean;
    effectivePolicy?: {
      tools: readonly string[] | null;
      origins: readonly string[] | null;
    };
    reason?: string;
    screenshots?: PlatformBrowserScreenshot[];
    notices?: string[];
    handoff?: { waited: boolean; resumed: boolean };
  };
  sessionId: string | null;
  turnId: string;
  /**
   * The project this turn ran in.
   *
   * A CONTINUATION does not send one — it is read off the session row — so
   * without this a caller holding only the turn cannot say where the session
   * lives, and the session permalink cannot be composed. That is not
   * hypothetical: it is the one operation whose scope is never resolved
   * locally, so nothing else in the response or the context carries it.
   */
  projectId: string;
  reply?: string;
  finishReason?: string | null;
  toolCalls?: PlatformTurnToolCall[];
  trace?: PlatformTurnTrace;
  usage?: PlatformTurnUsage;
  model?: { id: string; provider: string };
  toolMode?: PlatformToolMode;
  /**
   * WHICH ENGINE RAN: `"emulated"` or `"harness:<id>"` (e.g.
   * `"harness:claude-code"`).
   *
   * Read this field rather than inferring an engine from the model id. It is
   * the only thing that reports which engine ran, and `hostId` is per-turn
   * rather than pinned: a continuation that omits it is refused outright when
   * the session named only a host, and cannot reach a harness at all when the
   * session pinned a target of its own.
   */
  engine?: string;
  /** The saved host this turn executed as, when it named one. */
  hostId?: string;
  /** Servers omitted from this interactive turn. Absent on older servers. */
  skippedServers?: Array<{
    serverId: string;
    serverName: string;
    reason:
      | "hosted_requires_https"
      | "hosted_stdio_unsupported"
      | "needs_sign_in"
      | "unreachable"
      | "other";
    message: string;
  }>;
  advertisedToolCount?: number;
  excludedToolCount?: number;
  persisted: { outcome: string; version?: number };
  origin: string;
  /** Set when an idempotencyKey replayed an already-completed turn. */
  replay?: true;
  message?: string;
}

/** One message from a session transcript, at its ABSOLUTE transcript index. */
export interface PlatformChatMessage {
  /**
   * Position in the STORED transcript, not in the returned page. Trace spans
   * reference messages positionally, so renumbering per page would break the
   * one join the detail read exists to enable.
   */
  index: number;
  role: string;
  content: unknown;
  /**
   * Set when part of `content` was cut. Cut content keeps its JSON type; see
   * `truncatedFields` for what was shortened.
   */
  truncated?: true;
  /** Each cut, with its path under `content`. */
  truncatedFields?: PlatformTruncatedField[];
}

/** Session metadata plus a bounded window of raw messages. */
export interface PlatformChatSessionDetail {
  chatSessionId?: string;
  apiConfigState?: "unconfigured" | "configured";
  browser?: PlatformSessionBrowser | null;
  usage?: { cumulativeInputTokens?: number; cumulativeOutputTokens?: number };
  sessionId: string;
  projectId: string | null;
  origin: string | null;
  /**
   * The goal run, and its goal, that produced a goal-run session, in a swarm
   * run or not; null for any other session. `goalId` is also null when the run
   * can't be read, so check `goalRunId` to tell the kind of session. Absent on
   * servers that predate the fields.
   */
  goalRunId?: string | null;
  goalId?: string | null;
  modelId: string | null;
  version: number | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  toolMode: PlatformToolMode | null;
  environmentId: string | null;
  /** `null` — never 0 — when the transcript could not be read. */
  messageCount: number | null;
  transcriptUnavailable?: true;
  messages: PlatformChatMessage[];
  /**
   * Where the next page starts, present while messages remain. A page can
   * stop before `limit` to stay under its size ceiling, so follow this rather
   * than counting.
   */
  nextMessageIndex?: number;
}

/** One turn's entry in a trace read. */
export interface PlatformChatSessionTraceTurn {
  setupHashAtTurn?: string;
  setupStatus?: "complete" | "incomplete";
  setupIncompleteReasons?: string[];
  browser?: {
    browserSessionId: string;
    bootId?: string;
    box?: { sandboxRowId: string } | { computerId: string };
  };
  screenshots?: PlatformBrowserScreenshot[];
  turnId: string;
  promptIndex: number;
  startedAt: number;
  endedAt: number;
  finishReason?: string;
  modelId?: string;
  usage?: PlatformTurnUsage;
  spanCount: number;
  spans?: unknown[];
  /**
   * The spans could not be read. DISTINCT from an empty `spans` array, which
   * means the turn genuinely made no recorded calls — the two lead to opposite
   * conclusions about a turn.
   */
  spansUnavailable?: true;
  /** Fewer spans came back than the turn recorded. */
  spansTruncated?: true;
  /** The MCP event that started this turn; absent on every other turn. */
  event?: PlatformChatSessionTraceEvent;
}

/**
 * The MCP event that started a turn: a background trigger run, or a
 * Playground event turn. Identity only: the event's data stays in the
 * transcript.
 */
export interface PlatformChatSessionTraceEvent {
  name: string;
  /** The server's id for the event. */
  eventId?: string;
  /** When the server says the event occurred, exactly as it sent it. */
  timestamp?: string;
  /** When MCPJam received the event, in epoch ms like the turn's `startedAt`. */
  receivedAt: number;
  /** The subscription's delivery mode; absent when it is not known. */
  delivery?: "poll" | "push" | "webhook";
  /** `server` when the MCP server sent it, `simulation` for a test event. `replay` is reserved. */
  origin: "server" | "simulation" | "replay";
  /** MCPJam's id for the event subscription. */
  subscriptionId?: string;
  /** The background trigger that ran the turn; background trigger runs only. */
  triggerId?: string;
}

export interface RecordedAppOpening {
  promptIndex: number;
  toolCallIds: string[];
  arguments?: Record<string, unknown>;
}

export interface PlatformChatSessionTrace {
  recordedAppOpening?: RecordedAppOpening;
  appRecording?: RecordedAppTrace;
  clientActions?: ClientActionReceipt[];
  projectId?: string | null;
  chatSessionId?: string;
  sessionId: string;
  origin: string | null;
  traceVersion: number;
  turnCount: number;
  turns: PlatformChatSessionTraceTurn[];
  latestPromptIndex?: number;
}

/** One interactive element in a widget snapshot, ready to use as a step target. */
export interface PlatformSnapshotElement {
  role?: { role: string; name?: string };
  testId?: string;
  text?: string;
  /** More than one element matched — pass `nth` on a step target to pick one. */
  ambiguous?: true;
}

/**
 * A rendered MCP App widget as TEXT.
 *
 * The point is that it is ACTIONABLE, not merely descriptive: the elements come
 * back in the same role/name/testId vocabulary the interaction steps accept, so
 * a caller reads a control here and addresses it directly.
 */
export interface PlatformWidgetSnapshot {
  mode: "a11y";
  tree: string;
  elements: PlatformSnapshotElement[];
  truncated?: true;
  capturedAt: number;
  note?: string;
}

/** The verdict and evidence from one headless widget render. */
export interface PlatformWidgetRender {
  status: string;
  resourceUri?: string;
  bridgeInitialized?: boolean;
  /**
   * What the widget logged, and what it was blocked from reaching. Both matter
   * more than they look: a widget that "renders" while every fetch is blocked
   * photographs perfectly and is broken.
   */
  consoleErrors?: string[];
  blockedRequests?: string[];
  snapshot?: PlatformWidgetSnapshot;
  /** Present only when `includeScreenshot` was explicitly requested. */
  screenshot?: { mimeType: string; base64: string };
  timings?: { renderMs?: number; totalMs?: number };
}

/**
 * Which session surface a row came from. Open-ended on the wire: switch on it
 * and tolerate an unknown value rather than assuming this list is closed.
 *
 * `"scenario"` and `"study"` are the SAME surface under two vocabularies: a
 * client built with `apiVocabulary: 2` reads `"study"`, one without the option
 * reads `"scenario"`. The union carries both because one client's calls may
 * cross the boundary — a value read from a cache or a stored filter predates
 * the option it was read under.
 */
export type PlatformSessionSourceType =
  | "direct"
  | "scenario"
  | "study"
  | "eval"
  | "swarm";

/**
 * The session's parent run, discriminated on `kind`. Also open-ended.
 *
 * Under `apiVocabulary: 2` the discriminant reads `"study"` or `"goalRun"`
 * and the noun-bearing ids are re-keyed to match (`studyId`, `goalRunId`,
 * `goalRefId`). Both spellings are declared because both are reachable; which
 * one a given response carries is decided by the client's option, so a caller
 * that set it reads only the canonical half.
 */
export interface PlatformSessionParentRef {
  kind: "evalRun" | "journeyRun" | "goalRun" | "scenario" | "study";
  /** Human-readable parent name; null when the parent row is gone. */
  label: string | null;
  iterationId?: string;
  /** eval only; null means Quick Run (no suite run exists). */
  suiteRunId?: string | null;
  suiteId?: string | null;
  journeyRunId?: string;
  /** swarm only, vocabulary 2. */
  goalRunId?: string;
  /** swarm only, vocabulary 2. */
  goalRefId?: string | null;
  /** study only, vocabulary 2. */
  studyId?: string;
  journeyRefId?: string | null;
  scenarioId?: string;
}

/**
 * Where a human goes to read a session. Always present.
 *
 * A PROJECTION of `PlatformPermalink`, not a widening of it: the wire
 * contract for `/v1/sessions` rows is exactly `{path, url}` today, and adding
 * `label`/`resource` as REQUIRED fields would make every older backend's
 * response fail a client that trusted the type. Deriving it from
 * `PlatformPermalink` instead of restating the two fields is what stops the
 * shared permalink shape and the session wire shape from drifting apart —
 * rename `path` there and this stops compiling here.
 *
 * The backend may later add `label`/`resource` as OPTIONAL fields without
 * breaking a client built against this.
 */
export type PlatformSessionLink = Pick<PlatformPermalink, "path" | "url">;

/**
 * One row of the unified, cross-surface sessions feed
 * (`GET /projects/{projectId}/sessions`).
 *
 * Distinct from `PlatformChatSession`, which is the Playground-only projection
 * behind the older `/chat-sessions` route: this one spans every surface,
 * carries a typed parent reference, and pages on an opaque cursor.
 */
export interface PlatformSessionSummary {
  id: string;
  chatSessionId: string;
  projectId: string | null;
  sourceType: PlatformSessionSourceType;
  origin: string | null;
  status: string;
  synthetic: boolean;
  lockReason: string | null;
  title: string | null;
  firstMessagePreview: string;
  /** Direct sessions only: "private" | "project". null elsewhere. */
  visibility: string | null;
  ownedByViewer: boolean;
  startedAt: number;
  lastActivityAt: number;
  modelId: string | null;
  messageCount: number;
  /** Absent (not 0) when the session never reported the counter. */
  cumulativeUserMessageCount?: number;
  cumulativeToolCallCount?: number;
  cumulativeInputTokens?: number;
  cumulativeOutputTokens?: number;
  parentRef: PlatformSessionParentRef | null;
  link: PlatformSessionLink;
  /**
   * Transcript-scope results only: a window of the transcript around the
   * match. `null` when no window could be located; ABSENT on title-scope
   * results, which have no transcript to quote.
   */
  matchPreview?: string | null;
}

/**
 * The sessions page, plus the server's echo of the search scope it actually
 * honored.
 *
 * The echo exists so a client can tell an UNDERSTOOD `scope` from an IGNORED
 * one. A backend predating the parameter drops it silently and returns title
 * results; without the marker those are indistinguishable from the transcript
 * results the caller asked for. `scope` is optional here precisely because
 * such a backend omits it — its absence is the signal, and callers requesting
 * a non-default scope must check for it.
 */
export type PlatformSessionsPage = PlatformPage<PlatformSessionSummary> & {
  scope?: string;
};

/**
 * An audited, time-boxed override of a run's gate.
 *
 * A waiver never changes the run's own `result` — the run keeps its honest
 * verdict, and every reader that honors the waiver says so out loud instead.
 * That is what makes "no silent waiver" checkable rather than promised: the
 * evidence and the override are two separate records, and nothing collapses
 * them.
 */
export interface PlatformGateWaiver {
  id: string;
  suiteId: string;
  /** The run this waiver covers. Suite-wide waivers are not honored. */
  runId: string | null;
  /**
   * Why the gate was overridden, as the granter wrote it.
   *
   * UNREDACTED free text, retained for the life of the suite and readable by
   * anyone who can see it. Any surface that ACCEPTS one must say so before
   * taking it — see `GATE_WAIVER_REASON_NOTICE` in the gate engine.
   */
  reason: string;
  /** Epoch ms. Always in the future at creation, and capped at 30 days out. */
  expiresAt: number;
  createdAt: number;
  createdBy: string;
  /** `null`, never absent, when it cannot be resolved (e.g. a deleted user). */
  createdByEmail: string | null;
  revokedAt: number | null;
  revokedBy: string | null;
  /**
   * Whether it is in force right now — neither revoked nor expired.
   *
   * A client that must not honor a lapsed waiver should re-derive this from
   * `expiresAt` rather than trust it: the platform computes it at read time,
   * and a cached read can outlive the instant it changes.
   */
  active: boolean;
  /**
   * WHAT was overridden, captured at waive time so a later edit to the suite's
   * criteria cannot rewrite the record.
   *
   * `null` for a run decided by the v2 verdict policy: that policy's identity
   * is recorded on the audit event instead, because this shape cannot hold it
   * and filling it in would be a false record rather than an incomplete one.
   */
  policySnapshot: { minimumPassRate: number } | null;
}

/**
 * The result of granting or revoking a waiver.
 *
 * `status` distinguishes the write from the two IDEMPOTENT no-ops, and both
 * no-ops are successes rather than errors:
 *
 *   - `conflict` — a waiver was already in force, and `waiver` is that
 *     EXISTING one rather than a second row.
 *   - `already_revoked` — this waiver had already been revoked, and `waiver`
 *     reports the original revocation rather than restamping it, so the record
 *     of who actually ended it survives a second call.
 *
 * `republishedChecks` counts the GitHub Check Runs brought back in line by
 * this write. A published check is a persisted verdict, not a live read, so
 * `0` here on a repository with checks connected means the visible CI status
 * did not change — worth surfacing, since the check is the thing that gates
 * the merge.
 */
export interface PlatformGateWaiverWriteResult {
  status: "created" | "conflict" | "revoked" | "already_revoked";
  republishedChecks: number;
  waiver: PlatformGateWaiver;
}

/** The active waiver over a run, or `null` when there is none. */
export interface PlatformGateWaiverRead {
  waiver: PlatformGateWaiver | null;
}

/**
 * The DECLARED launcher on a run — see `PlatformEvalRun.launcher`.
 *
 * `kind` is allowlisted to the three origins the platform cannot observe for
 * itself. The stamped origins (`ui`, `api`, `sdk`, `schedule`, `github_check`,
 * `benchmark`) are deliberately NOT declarable: a client that could restate one
 * could paint a `ui` badge on an API run.
 */
export interface PlatformEvalRunLauncher {
  kind: "cli" | "mcp" | "github_action";
  /** The launching program, e.g. `"mcpjam-cli"` or an MCP client's user-agent. */
  client?: string;
  version?: string;
}

/** The VERIFIED attribution on a run — see `PlatformEvalRun.attribution`. */
export interface PlatformEvalRunAttribution {
  surface: "rest" | "cli" | "mcp" | "slack" | "discord" | "workspace";
  /** The API key id the request authenticated with. The KEY, never the secret. */
  apiKeyId?: string;
}

/**
 * Full eval run record, as returned by `GET /projects/{p}/eval-runs/{runId}`
 * and the suite run-history listing. Distinct from `PlatformEvalRunSummary`,
 * the condensed latest-run projection embedded in `PlatformEvalSuite`.
 */
export interface PlatformEvalRun {
  journey?: {
    caseId: string;
    revisionId: string;
    goalCompletion: { role: "required" | "advisory"; threshold: number };
  };
  name?: string;
  tags?: string[];
  runMetadata?: Record<string, string | number | boolean>;
  ciMetadata?: import("../eval-reporting-types.js").EvalCiMetadata;
  runEvaluationsByCase?: import("../run-evaluators.js").CaseRunEvaluation[];
  id: string;
  suiteId: string;
  runNumber: number | null;
  /**
   * Poll until TERMINAL. The four terminal statuses are `"completed"`,
   * `"failed"`, `"cancelled"` and `"timed_out"`.
   *
   * `"grading"` is NOT terminal. Every trial has finished and the run is being
   * held for its gating judge — up to 30 minutes — with `result` still
   * `"pending"`. A poller that stops there reports a run with no verdict as
   * though it had one; keep polling until the status is one of the four above.
   * Absent on API deployments that predate the hold.
   */
  status: string;
  /**
   * Verdict once terminal: `"passed" | "failed" | "inconclusive" | null`.
   *
   * `"inconclusive"` exists only under `verdictPolicyVersion: 2` and is NOT a
   * failure: the run did not measure the server well enough to say (too few
   * gradeable trials, too many evaluator errors), so a gate that folds it into
   * `failed` reports a server defect the run never observed. Read
   * `verdictSummary.reasons` for which check withheld the verdict.
   */
  result: string | null;
  summary: {
    total?: number;
    passed?: number;
    failed?: number;
    passRate?: number;
  } | null;
  /**
   * Run origin, STAMPED BY THE PLATFORM: `"ui" | "api" | "sdk" | "schedule" |
   * "github_check" | "benchmark"`.
   *
   * Everything created through the public API is `"api"` — including a run
   * launched by the CLI, by a GitHub Actions job, or by an MCP agent, because
   * from the server's side all three are API calls. That is what makes this
   * field usable as audit truth and what makes it useless as a badge; read
   * `launcher` for the caller's own claim about which of the three it was.
   */
  source: string;
  /**
   * The run's DECLARED launcher — what the launching process said it was, sent
   * as `x-mcpjam-launcher` at launch time.
   *
   * A LABEL, never an authorization input. ABSENT when the launcher declared
   * nothing, which is NOT the same as `"ui"`: a run with no launcher was not
   * launched by any of the three declarable origins, and reading absence as
   * "the app did it" would invent a claim nobody made.
   */
  launcher?: PlatformEvalRunLauncher;
  /**
   * VERIFIED agent attribution, minted by the platform from the credential the
   * run authenticated with — never from anything the caller sent.
   *
   * The audit-grade half of the pair: `launcher` says what the client called
   * itself, `attribution.surface` says what the credential proved. Absent when
   * the credential carried no attribution claims.
   */
  attribution?: PlatformEvalRunAttribution;
  /**
   * The account the run used on each server, recorded when it started.
   * ABSENT when the run recorded none (runs from before accounts were
   * recorded); `[]` means it recorded that it used none.
   */
  accounts?: PlatformEvalRunAccount[];
  notes: string | null;
  /**
   * The next step when MCPJam credits stopped this run: what to do, who does
   * it, and the link. Recorded on the run by the backend when a credit stop
   * finalizes it. ABSENT on every other run and on deployments that do not
   * record it, so a reader prefers it and falls back to the per-iteration
   * `infraError.recovery`. The wire value is unvalidated; parse it with
   * `parseCreditRecovery` before trusting its fields.
   */
  creditRecovery?: unknown;
  /**
   * On a terminal run, the exact cases a `resumeFromRunId` launch of it would
   * run, chosen by the backend. ABSENT on deployments that do not serve it;
   * the wire value is unvalidated, so read it with `parseResumeSelection`.
   */
  resumeSelection?: { caseIds: string[]; totalCaseCount: number };
  /**
   * On a finished run the server would refuse to resume, why. The one reason
   * today is `RESUME_SOURCE_TOO_LARGE`: too many trials or unfinished cases to
   * list. ABSENT on deployments that do not serve it, which omit
   * `resumeSelection` for such a run without saying why.
   */
  resumeRefusal?: { reason: string };
  /**
   * The project environment this run executed against, read from the run's
   * immutable config snapshot — NOT the suite's current attachments, which may
   * have changed since. `null` for a legacy (saved-server-selection) run, and
   * absent on API deployments that predate run environment attribution.
   */
  environment?: PlatformEvalRunEnvironment | null;
  /** Durable execution client; absent on older runs. Distinct from launcher. */
  client?: {
    id: string | null;
    name: string;
    hostStyle?: string;
    modelId?: string;
    source: "environment" | "attached_host" | "suite_default" | "sdk";
  };
  /** Shared by every per-target run from the same fan-out launch. */
  runGroupId?: string;
  /**
   * The run this one re-ran a subset of (see `rerunEvalRun`). Present only
   * with `rerunScope`.
   */
  rerunOfRunId?: string;
  /**
   * `failed_cases`: this run re-ran only the cases of `rerunOfRunId` that did
   * not pass. Its pass rate is biased by that selection, so it is never a
   * suite's latest run, a trend point, or a baseline. Absent on every other
   * run, and on deployments that predate reruns.
   */
  rerunScope?: PlatformEvalRunRerunScope;
  /** Model the run actually executed with. Absent on pre-attribution rows. */
  effectiveModelId?: string;
  /** `case` uses the sole snapshot model; the other values describe environment attribution. */
  modelSource?: "client_default" | "override" | "case";
  /**
   * Which engine executed the run: `"emulated"` (the platform's own turn loop)
   * or `"harness:<id>"` (a real agent runtime such as Claude Code).
   *
   * ABSENT means the run recorded no engine — a run created before the
   * platform attributed one. Treat that as UNKNOWN, never as `"emulated"`:
   * those are different claims, and the runs whose engine was never recorded
   * are exactly the ones a reader must not vouch for.
   */
  executionEngine?: "emulated" | `harness:${string}`;
  /**
   * Whether the run's score evidence verified at ingest.
   *
   * TRI-STATE, and the third state matters: `"valid"` means the backend
   * checked and the definitions and results agree; `"invalid"` means they did
   * not; `null`/absent means NO VERDICT WAS PRODUCED — an API deployment that
   * predates integrity checking. A score gate must treat `null` exactly like
   * `"invalid"`: absent evidence is not valid evidence.
   */
  scoreIntegrity?: "valid" | "invalid" | null;
  /**
   * The verdict policy this run was decided under, frozen at run start.
   *
   * ABSENT means legacy percent-threshold grading — the run's `result` cannot
   * be `"inconclusive"` and there is no `verdictSummary` to read. A caller
   * that gates on fractions or on validity must check this first rather than
   * assume a missing summary means a clean run.
   */
  verdictPolicyVersion?: 2;
  /**
   * How the verdict was reached: the resolved validity policy, the measured
   * rates with their denominators and exclusions, the per-case and
   * per-execution-variant aggregates, and the exact reasons.
   *
   * Absent when the run was not decided under policy 2, or when the stored
   * summary failed contract validation at the boundary — a public caller never
   * receives a partially-valid decision, since a gate cannot tell the
   * difference between a missing field and a satisfied check.
   */
  verdictSummary?: EvalVerdictDecision;
  /**
   * Why a policy-2 run could not be decided from its own evidence (a missing
   * or malformed policy snapshot, mixed evaluator configs). Accompanies an
   * `"inconclusive"` result; it is never a task failure.
   */
  verdictPolicyIntegrityError?: string;
  /**
   * The waiver currently in force over this run's gate, or `null`.
   *
   * Gated on being able to VIEW the run, deliberately not on being able to
   * grant a waiver: a waiver only its grantors could see would not be a
   * visible one, and visibility is the half of the charter this field exists
   * to serve.
   *
   * `null` means no waiver. ABSENT means an API deployment that predates the
   * field, which is a different fact and must not be read as "not waived" by
   * anything that needs to be sure.
   *
   * Carried on the run projection rather than fetched separately so `eval
   * gate` — which already GETs this run — can fold a waiver into its report
   * without a second round trip on the gating path.
   */
  gateWaiver?: PlatformGateWaiver | null;
  createdAt: number;
  completedAt: number | null;
  /**
   * The common actionable-insights envelope. Present on the DETAIL response
   * only (lists stay compact) and absent on servers deployed before the
   * envelope existed — treat absence as `not_available`.
   */
  insights?: PlatformInsightsEnvelope;
  /**
   * Advisory LLM graders on this run, keyed by judge. Present on the DETAIL
   * response only (lists stay compact) and absent on API deployments that
   * predate the envelope.
   */
  judges?: PlatformEvalRunJudges;
  /**
   * Whether this run's imported cases carry evidence a gate may rely on.
   *
   * ABSENT means an API deployment that predates import eligibility — a
   * different fact from `legacy`, and one a gate must treat as "no opinion,
   * behave as before" rather than as "no imported cases". Present on the
   * detail response; lists stay compact.
   */
  importEligibility?: PlatformImportEligibility;
}

/**
 * The advisory graders that can run against a finished eval run. An envelope
 * rather than a bare `judge` field because `goalCompletion` is one of several:
 * `groundedness` sits beside it, and a future judge is a new key here rather
 * than a reshaped response. A judge absent from this object is one this
 * deployment does not have.
 */
export interface PlatformEvalRunJudges {
  /** Grades each case's final answer against its expected output. */
  goalCompletion?: PlatformEvalRunGoalCompletionJudge;
  /** Grades whether each answer is SUPPORTED by its tool trajectory. */
  groundedness?: PlatformEvalRunGroundednessJudge;
}

/**
 * State every judge reports. Written as a base each judge EXTENDS rather than a
 * generic: the per-judge `cases` differ in shape, and spelling each judge out
 * keeps the wire schema checkable field by field.
 */
export interface PlatformEvalRunJudgeState {
  /**
   * `null` means the judge was NEVER requested for this run — a different
   * answer from "requested and produced nothing". Poll rather than
   * re-requesting while this is `"pending"`.
   */
  status: "pending" | "completed" | "failed" | null;
  /** Machine-readable failure reason, set alongside `status: "failed"`. */
  errorCode: string | null;
  summary: string | null;
  generatedAt: number | null;
  modelUsed: string | null;
  /** Pass threshold the results were scored against (`passed = score >= it`). */
  threshold: number | null;
}

export interface PlatformEvalRunGoalCompletionJudge
  extends PlatformEvalRunJudgeState {
  progress?: {
    total: number;
    completed: number;
    errors: number;
    skipped: number;
  };
  judgeTemplateVersion?: number;
  judgeTemplateHash?: string;
  /**
   * Per-iteration measurements and unscored errors on terminal jobs.
   * Pending jobs expose progress; failed jobs retain completed measurements.
   */
  cases: PlatformEvalRunGoalCompletionCase[];
}

export interface PlatformEvalRunGroundednessJudge
  extends PlatformEvalRunJudgeState {
  /** Per-case grades. EMPTY unless `status` is `"completed"`. */
  cases: PlatformEvalRunGroundednessCase[];
}

/** Shared per-case fields every judge reports. */
export interface PlatformEvalRunJudgeCase {
  /**
   * The stable AUTHORED-case identity, as persisted. NOT a case row id — do
   * not join it against the ids the per-case routes take.
   */
  caseKey: string;
  /**
   * The iteration this case graded — the join key between a judge case and
   * the iterations the run returns, since `caseKey` is a storage key and
   * joins to nothing.
   *
   * Optional because judge results written before it was persisted carry
   * none: a caller must be able to tell "this run predates the join key"
   * from a value it could act on.
   */
  iterationId?: string;
  score: number | null;
  passed: boolean;
  reason: string | null;
}

export interface PlatformEvalRunGoalCompletionCase
  extends PlatformEvalRunJudgeCase {
  status?: "scored" | "error" | "skipped";
  gradingKey?: string;
  errorCode?: string;
  judgeTemplateVersion?: number;
  judgeTemplateHash?: string;
  evidenceHash?: string;
  evidenceManifest?: JudgeEvidenceManifest;
  /** Rubric criteria the answer satisfied. */
  rubricHits: string[];
}

export interface PlatformEvalRunGroundednessCase
  extends PlatformEvalRunJudgeCase {
  /** Claims the tool trajectory does not support. */
  unsupportedClaims: string[];
}

// ── Pre-run disclosure ───────────────────────────────────────────────────
//
// Hand-mirrored from the backend's `RunDisclosure` contract
// (mcpjam-backend `convex/lib/evalDisclosure.ts`), field names identical on
// purpose — this is the one copy the SDK keeps in sync by hand rather than
// importing, since the backend module is server-only. `execution.locus` is
// the one field the backend cannot fill in itself (see
// `PlatformEvalRunDisclosureLocus`); everything else here is a direct
// projection of what `GET /projects/{p}/eval-suites/{id}/run-disclosure`
// returns.

/** The closed set `resolveChatProvider` can return, named so a surface can
 * exhaust it. */
export type PlatformDisclosureRailDestination = "gateway" | "openrouter";

export interface PlatformManagedRailDisclosure {
  managed: true;
  possibleDestinations: readonly PlatformDisclosureRailDestination[];
  /** VOLATILE: the routing mode is read per request, so this can differ from
   * the destination the run actually uses minutes later. */
  outcomeIfRunNow: {
    destination: PlatformDisclosureRailDestination;
    observedAt: number;
    volatile: true;
  };
  inputs: {
    mode: string;
    gatewayEligible: boolean;
    hasOpenRouterFallback: boolean | null;
  };
  ruleLocation: string;
  authoritativePerRequestRecord: string;
}

export interface PlatformNotApplicableRailDisclosure {
  managed: false;
  notApplicable: true;
  reason: string;
  authoritativePerRequestRecord: string;
}

export type PlatformRailDisclosure =
  | PlatformManagedRailDisclosure
  | PlatformNotApplicableRailDisclosure;

export type PlatformDisclosureTenantEgress =
  | "mcpjam-hosted"
  | "byok-cloud"
  | "byok-local"
  | "unknown";

export interface PlatformByokDisclosure {
  providerKey: string;
  runtimeLocation: "cloud" | "local";
  /** HOST ONLY, never the full configured URL. */
  baseUrlHost?: string;
}

export interface PlatformDisclosedModel {
  modelId: string;
  /** `null` when the classifier declines to classify. Kept as `string` rather
   * than a closed union so a newly recognised provider on the backend does
   * not need a matching SDK release to pass through. */
  provider: string | null;
  customProviderName?: string;
  tenantEgress: PlatformDisclosureTenantEgress;
  byok?: PlatformByokDisclosure;
  rail: PlatformRailDisclosure;
  /**
   * Where this model's BYOK / provider facts came from: the run's own
   * execution records, or the organization's provider configuration AS IT IS
   * NOW (a pre-run disclosure, or a run recorded before records existed —
   * which may not be what ran). Absent on older backends.
   */
  provenance?: PlatformDisclosureProvenance;
  /** Present exactly when `provenance === "execution-record"`. */
  recorded?: PlatformRecordedExecutionDisclosure;
}

export type PlatformDisclosureProvenance =
  | "execution-record"
  | "inferred-from-current-config";

/** What one model's execution records say, aggregated. */
export interface PlatformRecordedExecutionDisclosure {
  /** How many records (iterations / sessions / calls) were read. */
  records: number;
  /** Each record's resolved rail, first-seen order, deduplicated. */
  resolvedRails: readonly string[];
  /** Every rail any recorded attempt used (fallbacks included). */
  attemptedRails: readonly string[];
  /** Offering provider keys (`gateway`, `openrouter`, `azure`, `custom:x`). */
  providerKeys: readonly string[];
  /** Deviation kinds any record carries (`provider_fallback`, …). */
  deviations: readonly string[];
}

/**
 * The closed value set of `execution.engine`. `'mixed'` is reachable only on
 * an environment fan-out that resolved more than one distinct engine —
 * `engines` then carries the per-plan detail and `'mixed'` is a summary, not
 * a fourth runtime kind.
 */
export type PlatformDisclosureEngine =
  | "emulated"
  | "mixed"
  | `harness:${string}`;

/**
 * Whether this run executes MCPJam-hosted or on the caller's own machine.
 *
 * RESERVED for the inspector to fill in: the backend contract cannot answer
 * this (only the executing process knows), so the inspector route composes
 * it onto every `execution` section it returns. `known: false` is kept in
 * the union defensively — a caller MUST NOT treat it as `hosted: false`.
 */
export type PlatformEvalRunDisclosureLocus =
  | { known: true; hosted: boolean }
  | { known: false; reason: string };

export interface PlatformExecutionDisclosure {
  engine: PlatformDisclosureEngine;
  engines?: readonly PlatformDisclosureEngine[];
  sandbox: {
    engaged: boolean;
    vendor?: "e2b";
    because: string;
  };
  locus: PlatformEvalRunDisclosureLocus;
  models: readonly PlatformDisclosedModel[];
  /** Present when the plan resolved but its models did not — the empty list
   * then reads as "not derivable here" rather than "no model runs". */
  modelsUnresolved?: { reason: string };
}

export type PlatformEvalLlmTouchpointId =
  | "goalCompletion"
  | "groundedness"
  | "rubricChecks"
  | "customJudges"
  | "serverQuality"
  | "runInsights"
  | "runGroupQuality"
  | "metadataAttribution"
  | "suspectedCondition"
  | "evalFindingsPipeline";

export type PlatformDisclosureFires =
  | "auto-on-completion"
  | "explicit-request-only"
  | { disabled: true; reason: string };

export interface PlatformAnalysisTouchpointDisclosure {
  touchpoint: PlatformEvalLlmTouchpointId;
  label: string;
  model: string;
  rail: {
    fixed: "openrouter" | null;
    because: string;
    routing?: PlatformAnalysisRouting;
  };
  destinations: readonly string[];
  evidenceSent: readonly string[];
  fires: PlatformDisclosureFires;
}

export interface PlatformCaptureDisclosure {
  captureLevel: string;
  reportingMode: string;
  tiersImplemented: boolean;
  redaction: {
    kind: string;
    module: string;
    isDlp: boolean;
    limitation: string;
    appliesTo: readonly string[];
    /**
     * What an analysis provider may keep or train on, read off the backend's
     * per-call provider policy. Absent on older backends.
     */
    providerRetention?: PlatformProviderRetentionDisclosure;
  };
  exportDefaults: {
    includeContent: boolean;
    ruleLocation: string;
    note: string;
  };
}

export interface PlatformProviderRetentionDisclosure {
  openrouter: { data_collection: "allow" | "deny"; zdr?: boolean };
  gateway: { disallowPromptTraining: boolean; zeroDataRetention?: boolean };
  /** True when both rails require zero data retention on every call. */
  zeroDataRetention: boolean;
  appliesTo: readonly string[];
  /** Named, not omitted: what this policy deliberately does not cover. */
  notAppliedTo: readonly string[];
  note: string;
}

export interface PlatformRetentionDisclosure {
  planName: string;
  /** The POLICY number from plan entitlements. `null` ⇒ uncapped by policy. */
  policyDays: number | null;
  source: string;
  enforced: boolean;
  enforcementBlockers: readonly string[];
  /** What actually happens today — never re-derive this from `policyDays`,
   * an unenforced policy keeps data indefinitely regardless of its number. */
  effectiveToday: "kept-indefinitely" | "swept-after-policy-days";
  evidentiaryClasses: readonly string[];
  backupStatement: {
    vendor: string;
    capturedAt: string;
    sourceUrl: string;
    statements: readonly string[];
  };
}

export type PlatformRegionDisclosure =
  | { stated: false; reason: string }
  | { stated: true; value: string; derivedFrom: string };

export interface PlatformSubprocessorDisclosure {
  vendor: string;
  role: string;
  dataCategories: readonly string[];
  capturedAt: string;
  sourceUrl: string;
  statements: readonly string[];
  engaged: boolean;
  because: string;
}

/**
 * WHY there is no `execution` section. Never interchangeable:
 *  * `'ingested-run'` — the SDK uploaded a run MCPJam did not execute;
 *  * `'plan-unresolved'` — a launchable plan whose environments did not
 *    resolve, so models ARE called, just not derivable at this point.
 *
 * A surface that renders `'ingested-run'` copy for a `'plan-unresolved'`
 * disclosure tells a user about to launch that nothing leaves — that exact
 * bug was caught and fixed in the backend half (g4a) and must not be
 * reintroduced at the presentation layer.
 */
export type PlatformExecutionAbsenceKind = "ingested-run" | "plan-unresolved";

/**
 * The pre-run disclosure contract: what happens to a run's content, computed
 * once by the backend and projected identically by every surface (pre-run
 * dialog, CLI, MCP tools, the `eval.run.launched` audit row).
 *
 * `execution` is present ONLY when a launch plan resolved; `executionAbsence`
 * exactly when it is absent. `analysis` is ALWAYS present — stored evidence
 * still reaches the judges even when nothing was executed here — so never
 * hide it just because `execution` is missing.
 */
export interface PlatformEvalRunDisclosure {
  contractVersion: number;
  computedAt: number;
  digest: string;
  execution?: PlatformExecutionDisclosure;
  executionAbsence?: { kind: PlatformExecutionAbsenceKind; reason: string };
  analysis: readonly PlatformAnalysisTouchpointDisclosure[];
  capture: PlatformCaptureDisclosure;
  retention: PlatformRetentionDisclosure;
  region: PlatformRegionDisclosure;
  subprocessors: readonly PlatformSubprocessorDisclosure[];
}

/**
 * Identity of the environment revision a run was pinned to. `name`/`revision`
 * are nullable only for tolerance of older snapshots that recorded a partial
 * ref; a current run always carries all three.
 */
export interface PlatformEvalRunEnvironment {
  id: string;
  name: string | null;
  revision: number | null;
}

/**
 * What a rerun narrows the source run to. `failed_cases`: every case with a
 * trial that is not completed and passed (cancelled and skipped trials do not
 * count). The platform selects the cases, never the caller.
 */
export type PlatformEvalRunRerunScope = "failed_cases";

/** `200` response of `GET /projects/{p}/eval-runs/{r}/rerun-preview`. */
export interface PlatformEvalRunRerunPreview {
  runId: string;
  suiteId: string;
  scope: PlatformEvalRunRerunScope;
  sourceStatus: string;
  /** `false` while the source run is still executing or grading. */
  sourceTerminal: boolean;
  totalCaseCount: number;
  selectedCaseCount: number;
  selectedCaseIds: string[];
  /**
   * Qualifying TRIALS by the most specific reason: `failed`,
   * `evaluator_error`, `timed_out`, `execution_failed`, `setup_failed`,
   * `pending`.
   */
  reasons: Record<string, number>;
  /** Trials that did not qualify: `passed`, `cancelled`, `skipped`. */
  excluded: Record<string, number>;
  /** The source finished and at least one case qualifies. */
  rerunnable: boolean;
}

/** `POST /projects/{p}/eval-runs/{r}/rerun` body. */
export interface PlatformEvalRunRerunBody {
  scope: PlatformEvalRunRerunScope;
  notes?: string;
  idempotencyKey?: string;
}

/**
 * `202` response of `POST /projects/{p}/eval-runs/{r}/rerun`. The new run is a
 * SUBSET of its source, so its pass rate is never the suite's latest run, a
 * trend point, or a baseline.
 */
export interface PlatformEvalRunRerunCreated {
  runId: string;
  suiteId: string;
  status: string;
  /** An idempotent retry returned the run it already started. */
  deduped?: boolean;
  rerunOfRunId: string;
  rerunScope: PlatformEvalRunRerunScope;
  servers?: Array<{ id: string; name?: string }>;
  environment?: PlatformEvalRunEnvironment | null;
}

/** `202` response of `POST /projects/{p}/eval-runs`. */
export interface PlatformEvalRunCreated {
  runId: string;
  suiteId: string;
  /**
   * The run's status. `running` on a fresh launch; on a replay (see
   * `deduped`), the existing run's own status — which may already be terminal,
   * or `"grading"` if that run is being held for its gating judge.
   */
  status: string;
  /**
   * This request REPLAYED an existing run rather than starting one — an
   * idempotency-key hit, or the short keyless dedupe window.
   *
   * A replayed run is NOT executed again, so a retry spends nothing further.
   * Absent on a fresh launch, and on an API deployment that predates the
   * signal — where absence means "not reported", not "fresh".
   */
  deduped?: boolean;
  /**
   * Echo of the request's `runGroupId`. Absent when the request sent none
   * and on older deployments. Use `createEvalRunGroup` to validate every
   * target before launching any runs.
   */
  runGroupId?: string;
  /** Per-case upsert outcomes for inline tests; empty on plain reruns. */
  caseUpsert: {
    committed?: Array<{ id?: string; name?: string }>;
    failed?: Array<{ id?: string; name?: string; error?: string }>;
  };
  /**
   * The servers the run connects to — explicit, or derived server-side from
   * the suite's saved selection when the request omitted serverIds. Absent
   * on older API deployments.
   */
  servers?: Array<{ id: string; name?: string }>;
  /**
   * The environment the run is pinned to, at the revision whose servers were
   * connected. Present even when the request omitted it: a suite with exactly
   * one attached environment auto-selects, and this is how a caller learns
   * that happened. `null` for a legacy run; absent on older API deployments.
   */
  environment?: PlatformEvalRunEnvironment | null;
}

/** Which target one entry of a grouped launch ran. Exactly one id is set. */
export interface PlatformEvalRunGroupTarget {
  environmentId?: string;
  namedHostId?: string;
  /** The target's display name, when the platform resolved one. */
  name?: string;
}

/**
 * One target's outcome in a grouped launch.
 *
 * DISCRIMINATED on `status` rather than "a runId when it worked, an error when
 * it didn't": a reader branches on one field instead of probing which optional
 * members happen to be present, and a target that failed can never be mistaken
 * for one that started with an unread `runId`.
 */
export type PlatformEvalRunGroupEntry =
  | {
      status: "started";
      target: PlatformEvalRunGroupTarget;
      runId: string;
      /**
       * The RUN's status (always `"running"` at launch). Named apart from the
       * entry's own `status` on purpose — two fields called `status` in one
       * object is how a reader ends up branching on the wrong one.
      */
      runStatus: string;
      /** True when this target replays a run already started with this key. */
      deduped?: boolean;
      servers?: Array<{ id: string; name?: string }>;
      environment?: PlatformEvalRunEnvironment | null;
      caseUpsert?: PlatformEvalRunCreated["caseUpsert"];
    }
  | {
      status: "failed";
      target: PlatformEvalRunGroupTarget;
      /**
       * `recovery` is set when MCPJam credits refused this target: no run was
       * created for it. Unvalidated on the wire; parse it with
       * `parseCreditRecovery`.
       */
      error: {
        code: string;
        message: string;
        recovery?: CreditRecovery;
        /** Whether this launch replayed a key already refused for credits. */
        idempotentReplay?: boolean;
      };
    };

/**
 * The receipt for `POST /eval-run-groups`: one run per target, under one
 * server-minted group id.
 *
 * A per-target failure does NOT abort its siblings, so a caller must read
 * `outcome` rather than assume a 202 means everything started.
 */
export interface PlatformEvalRunGroupCreated {
  runGroupId: string;
  suiteId: string;
  /**
   * `"started"` — every target launched; `"partial"` — some did and some did
   * not; `"failed"` — none did (still a 202: the group itself was valid, and
   * the per-target reasons are in `targets`).
   */
  outcome: "started" | "partial" | "failed";
  startedCount: number;
  failedCount: number;
  targets: PlatformEvalRunGroupEntry[];
  /**
   * The launch's key: the caller's, or one the server minted. Replaying the
   * request with it returns the started targets as their existing runs and
   * launches only the rest. Absent on deployments that predate it.
   */
  idempotencyKey?: string;
  /**
   * @deprecated Mirror of the FIRST started run, so readers written against
   * the single-run receipt keep working. Absent when nothing started. Read
   * `targets` instead — this describes one run out of several.
   */
  runId?: string;
  /** @deprecated See `runId`. */
  status?: string;
  /** @deprecated See `runId`. */
  servers?: Array<{ id: string; name?: string }>;
  /** @deprecated See `runId`. */
  environment?: PlatformEvalRunEnvironment | null;
  /** @deprecated See `runId`. */
  caseUpsert?: PlatformEvalRunCreated["caseUpsert"];
}

/**
 * `201` response of `POST /projects/{p}/eval-suites` — an authored, runnable
 * suite created from test-case definitions (NOT run; execute it with
 * `run_eval_suite`). Tolerant reader: unknown fields pass through.
 */
export interface PlatformEvalSuiteCreated {
  suiteId: string;
  /** Suite name as persisted; echoes the request name. */
  name: string;
  /** The HTTP servers the suite was configured against. */
  servers?: Array<{ id: string; name?: string }>;
  /** The clients (hosts) attached at create time; empty when none were named. */
  hosts?: Array<{ id: string; name?: string }>;
  /** Per-case create outcomes, mirroring eval-run caseUpsert. */
  caseUpsert: {
    committed?: Array<{ id?: string; name?: string }>;
    failed?: Array<{ id?: string; name?: string; error?: string }>;
  };
}

/**
 * Public match-option vocabulary, mirroring the suite/case UI controls. The
 * route layer translates these to the internal match-option model.
 */
export interface PublicMatchOptions {
  /**
   * `any` = order ignored; `in-order` = expected calls must appear in order
   * (extra calls allowed between them); `exact` = exact sequence.
   */
  toolCallOrder: "any" | "in-order" | "exact";
  /** `unlimited`, or the max number of unexpected extra tool calls allowed. */
  extraToolCalls: "unlimited" | number;
  /** Argument comparison strictness. */
  arguments: "ignore" | "partial" | "exact";
}

/**
 * A deterministic pass/fail check. `type` is the check vocabulary (e.g.
 * `responseContains`, `toolCalledWith`); the remaining fields depend on it.
 */
export interface PublicCheck {
  type: string;
  [key: string]: unknown;
}

/** Per-case check override: how the case's checks combine with suite defaults. */
export interface PublicCheckOverride {
  mode: "inherit" | "replace" | "extend";
  list: PublicCheck[];
}

export interface PlatformExpectedToolCall {
  tool: string;
  arguments?: Record<string, unknown>;
}

/**
 * Goal-completion fields on `settings.judge`. Resolved over platform
 * defaults so this is what a run would actually grade with.
 */
export type PlatformEvalSuiteGoalCompletionJudge = {
  /** Judge is available on the suite. Does NOT by itself grade anything. */
  enabled: boolean;
  /** COMPUTED: `judgeSelection.modelId`, else the stored `judgeModel`. */
  model: string | null;
  /**
   * The judge's saved model choice (source, connection, effort), when the
   * suite stores one. May be a STORED legacy selection: "own key only".
   * Absent on an unlabelled suite and on older API deployments.
   */
  judgeSelection?: RequestedModelSelection;
  /** `"backfill"` when a conversion (not a person) chose `judgeSelection`. */
  judgeSelectionOrigin?: "backfill";
  /**
   * The flag that makes grading HAPPEN — fires the judge as each run
   * completes. Absent on older API deployments.
   */
  autoRun?: boolean;
  /**
   * Advisory pass threshold (`passed = score >= threshold`), in [0, 1].
   * Absent on older API deployments.
   */
  threshold?: number;
  /**
   * Whether the judge's verdict may DECIDE a trial or only describe it.
   *
   * Spelled in the vocabulary the request asked for: `required` under
   * vocabulary 2, `gating` under vocabulary 1. The API has always returned
   * this; the type omitted it, which left the CLI exporter unable to read
   * back a role a caller had just written. Absent on a suite that never set
   * one, and on older API deployments.
   */
  role?: "advisory" | "required" | "gating";
  /**
   * Presentation severity. Legal only with an advisory role. Absent when
   * the suite has none, and on older API deployments.
   */
  severity?: "warn";
  /**
   * The suite's own grading criteria, handed to the judge alongside each
   * case's expected output.
   *
   * The judge cites `id` in its reasons, which is what makes a verdict
   * auditable rather than a number — so ids are stable, unique, and
   * load-bearing. Editing this rubric RETIRES the suite's judge calibration:
   * agreement measured against criteria the suite no longer uses is
   * agreement with a question nobody is asking. Absent on older API
   * deployments and on suites with no criteria.
   */
  rubric?: JudgeRubric | null;
};

/**
 * Stored groundedness on the suite read DTO. Always advisory. Fields are
 * the stored values, not resolved defaults — C1 registers none.
 */
export type PlatformEvalSuiteGroundednessJudge = {
  role: "advisory";
  model: string | null;
  threshold: number | null;
  severity?: "warn";
};

/**
 * Everything a suite's settings say in the SAME words under both eval
 * vocabularies. The two fields whose NAME depends on the vocabulary — the
 * suite-default rules and the policy-2 default count — live on
 * {@link PlatformEvalSuiteSettings} (vocabulary 1) and
 * {@link PlatformEvalSuiteSettingsV2} (vocabulary 2).
 */
export interface PlatformEvalSuiteSettingsBase {
  /**
   * The SUITE-WIDE accuracy threshold, as a percentage in [0, 100].
   *
   * One rate over the whole run must reach this; individual cases have no
   * threshold of their own. It is not the per-case criterion in other units —
   * ten cases, nine always passing and one always failing, passes a 90%
   * suite-wide bar and fails a 0.9 per-case one — so dividing it by 100 moves
   * the bar for every suite with more than one case.
   *
   * ALWAYS `null` when {@link policy} is `"v2"`, whatever the suite's storage
   * still holds: such a suite is decided by
   * `verdictPolicyDefaults.passThreshold`, and the percent column left behind
   * by a criterion change is read by nothing. Read the threshold from
   * `verdictPolicyDefaults` there — converting this one would report a
   * threshold no run uses.
   */
  minimumAccuracy: number | null;
  /**
   * Suite-level FLOOR on per-case iterations, 1–10: every case runs at least
   * this many times (`max(case.iterations, minimumIterations)`). `null` means
   * no floor — the suite's real state, not a stand-in for 1. Absent on older
   * API deployments.
   *
   * A FLOOR, not a default: it RAISES a case's own count and never lowers it,
   * where `verdictPolicyDefaults.repetitions` applies only to a case that sets
   * no count of its own. A case at 2 resolves to 3 under a floor of 3 and to 2
   * under a default count of 3; a case at 7 resolves to 7 under either.
   */
  minimumIterations?: number | null;
  matchOptions: PublicMatchOptions | null;
  /**
   * LLM-as-judge configuration, RESOLVED — every field is layered over the
   * platform defaults, so this is what a run on this suite would actually
   * grade with.
   *
   * `model` stays nullable: older API deployments report the suite's raw
   * `judgeModel`, which is `null` for a suite that never picked one.
   */
  judge: PlatformEvalSuiteGoalCompletionJudge & {
    contractVersion?: 4;
    automatic?: boolean;
    /**
     * Stored groundedness, when the suite has a reserved slot. Read-only
     * while execution is unwired — PATCH refuses this key.
     */
    groundedness?: PlatformEvalSuiteGroundednessJudge;
  };
  /** Code evaluators as stored (EFTW-90). Absent from older deployments. */
  codeEvaluators?: CodeEvaluatorInput[];
  /** Setup and cleanup scripts, `null` when the suite has none. */
  scripts?: SuiteScriptsInput | null;
  /** Grading box settings, `null` when unset. */
  grading?: SuiteGradingInput | null;
  /**
   * The stored spelling of which criterion decides this suite's runs.
   *
   * `2` is PER-CASE GRADING: each case is graded against a `passThreshold`
   * FRACTION over its own `repetitions`, and a run is decided valid-first (an
   * invalid run is `"inconclusive"`, not failed).
   *
   * ABSENT means the SUITE-WIDE ACCURACY THRESHOLD: runs are graded by
   * `minimumAccuracy` (a suite-wide PERCENT) over
   * `max(case.iterations, minimumIterations)`, and there is no validity phase
   * at all, so such a run is never `"inconclusive"`. The two criteria differ
   * in SCOPE as well as units and are not convertible, which is why absence is
   * reported rather than defaulted — reading a historical percent as a
   * fraction silently moves every bar.
   *
   * The `2` is a WIRE spelling and stays one. It is not a version a caller
   * upgrades to and not a thing to render in front of a person; use
   * {@link policy} to branch, and the SDK's grading vocabulary for the words.
   */
  verdictPolicyVersion?: 2;
  /**
   * Which criterion decides this suite's runs, said in one word.
   *
   * The same fact `verdictPolicyVersion`'s presence carries, without the
   * inference — and without the ambiguity, since a per-case suite whose stored
   * defaults fail validation projects no version either. It is also the field
   * that tells a writer which threshold to send: `minimumAccuracy` (a percent)
   * on `legacy`, `passThreshold` (a fraction) on `v2`. Sending both is refused,
   * because there is no edit that means both.
   *
   * Absent on older API deployments; read absence as `legacy` only after
   * checking `verdictPolicyVersion`. When NEITHER is present the deployment
   * predates both and cannot say which criterion decides ANY suite — the two
   * are indistinguishable in its response, so the SDK refuses to read a policy
   * there rather than guessing (`gradingPolicyFromPlatformSuiteSettings`).
   */
  policy?: "legacy" | "v2";
  /**
   * Live quality-gate policy. `null` when the suite has none. Absent on
   * older API deployments that predate B2.
   */
  qualityGate?: SuiteGatePolicyV1 | null;
}

/** A suite's settings as vocabulary 1 (no header) spells them. */
export interface PlatformEvalSuiteSettings
  extends PlatformEvalSuiteSettingsBase {
  checks: PublicCheck[];
  /**
   * Suite defaults a case inherits under policy 2. Present only with
   * `verdictPolicyVersion: 2`, and only as a whole: `repetitions` without
   * `passThreshold` cannot answer what a case is graded against.
   */
  verdictPolicyDefaults?: PlatformEvalVerdictPolicyDefaults;
}

/**
 * A suite's settings as vocabulary 2 (`x-mcpjam-eval-vocabulary: 2`) spells
 * them: the suite-default rules are `defaultAssertions` and the policy-2
 * default count is `iterations`. Same facts, canonical words.
 */
export interface PlatformEvalSuiteSettingsV2
  extends PlatformEvalSuiteSettingsBase {
  defaultAssertions: PublicCheck[];
  /** As {@link PlatformEvalSuiteSettings.verdictPolicyDefaults}, spelled canonically. */
  verdictPolicyDefaults?: PlatformEvalVerdictPolicyDefaultsV2;
}

/**
 * The parts of the policy-2 suite defaults both vocabularies spell alike.
 * Fractions, never percents.
 */
export interface PlatformEvalVerdictPolicyDefaultsBase {
  /** Fraction of a case's trials that must pass, in [0, 1]. */
  passThreshold: number;
  /**
   * When a run's measurement counts as trustworthy enough to decide.
   *
   * DECLARED, not resolved: an omitted field is not "no minimum" but the
   * contract's default — `minCompletionRate` 0.8, `maxEvaluatorErrorRate` 0.1,
   * and an omitted `minEligibleTrials` requiring every configured trial
   * attempted plus at least one gradeable trial. The resolved policy a run was
   * actually decided under is on the run's `verdictSummary.validity`.
   */
  validity?: {
    minEligibleTrials?: number;
    minCompletionRate?: number;
    maxEvaluatorErrorRate?: number;
  };
}

/** Suite-level defaults under verdict policy 2, as vocabulary 1 spells them. */
export interface PlatformEvalVerdictPolicyDefaults
  extends PlatformEvalVerdictPolicyDefaultsBase {
  /** Trials per case unless the case overrides `repetitions`. */
  repetitions: number;
}

/** Suite-level defaults under verdict policy 2, as vocabulary 2 spells them. */
export interface PlatformEvalVerdictPolicyDefaultsV2
  extends PlatformEvalVerdictPolicyDefaultsBase {
  /** Iterations per case unless the case overrides `iterations`. */
  iterations: number;
}

/** The sandbox image a suite's eval runs boot from. */
export interface PlatformEvalSuiteComputerEnvironment {
  id: string;
  /** `null` when the pinned image could not be resolved. */
  name: string | null;
}

export interface PlatformEvalSuiteHost {
  id: string;
  name: string;
  /** Server names this host runs against, when resolved. */
  servers?: string[];
}

export interface PlatformEvalSuiteSchedule {
  enabled: boolean;
  /** Interval in minutes; preserved (not cleared) when `enabled` is false. */
  intervalMinutes: number | null;
  /**
   * The single attached environment scheduled runs launch (a schedule fires one
   * run, so a multi-environment suite must pin one). `null` for a legacy suite;
   * absent on older API deployments.
   */
  environmentId?: string | null;
  /**
   * What the schedule is DOING, which `enabled` cannot say.
   *
   * A schedule pauses itself: `paused_quota` when the organization ran out of
   * scheduled-run budget, `paused_auth` when the person it runs as lost their
   * access to the suite, `paused_failures` after repeated consecutive failures.
   * All three keep `enabled: true` — the schedule is still configured, it is
   * just not firing — so a caller that reads only `enabled` reports a healthy
   * automation that has not run in a week. Absent on older API deployments.
   */
  state?: "active" | "paused_quota" | "paused_auth" | "paused_failures" | null;
  /**
   * The user id the schedule runs AS. Scheduled runs use this person's
   * access, and the schedule pauses (`paused_auth`) if they lose it. Absent on
   * older API deployments.
   */
  createdBy?: string | null;
  /** Epoch ms of the next due firing, or `null` when nothing is due. */
  nextDueAt?: number | null;
  /** Consecutive failed firings; resets on the first success. */
  consecutiveFailures?: number;
}

/**
 * Full eval suite, returned by `GET`/`PATCH /eval-suites/{id}`. Public-model
 * shape — the route layer maps this to/from the internal Convex suite. Tolerant
 * reader: unknown fields pass through.
 */
/**
 * A suite's detail minus its settings — the one member whose SHAPE depends on
 * the eval vocabulary the request spoke. See {@link PlatformEvalSuiteDetail}
 * and {@link PlatformEvalSuiteDetailV2}.
 */
export interface PlatformEvalSuiteDetailBase {
  id: string;
  /**
   * The suite's declared file identity (`suite.id` in a suite file). Present
   * on file-owned suites; absent on UI-authored suites, which have no
   * declared id and cannot be claimed by `eval run --file`.
   */
  declaredId?: string;
  /**
   * Where this suite's configuration lives.
   *
   * `"ci"` means it is owned by a committed suite file or by SDK ingest, and
   * the platform REFUSES configuration writes to it — name, settings,
   * environments, schedule, models, skills, execution config and cases — with
   * `409` and `details.reason: "CI_OWNED_SUITE_READ_ONLY"`. Running, replaying,
   * comparing and DELETING are unaffected — deleting a suite is not editing
   * one, and it is the only cleanup an SDK-created suite has.
   *
   * To change one: edit its file and send that file's `suite.id` as
   * `declaredSuiteId` on the write, or duplicate the suite for an editable
   * copy. `declaredId` alone is not this answer — a suite created by SDK
   * ingest is CI-owned and has no declared id.
   *
   * OPTIONAL because it is additive: this package is versioned independently
   * of the Inspector deployment it talks to, and one that predates the suite
   * lock omits the field entirely. `undefined` means "this deployment does not
   * say", which is not the same as `"app"` — a reader that needs the
   * distinction should treat it as unknown rather than as editable.
   */
  managedBy?: "ci" | "app";
  name: string | null;
  description: string | null;
  projectId: string | null;
  /** LEGACY server selection by name. Not the project-environment attachments. */
  environment: {
    servers: string[];
    /**
     * The custom sandbox image this suite's eval runs boot a fresh computer
     * from. `null` means the provider's default base image. The `name` is the
     * one `list_sandbox_images` reports; it is `null` when the image could not
     * be resolved (deleted, or not visible to this caller). Absent on older
     * API deployments.
     */
    computerEnvironment?: PlatformEvalSuiteComputerEnvironment | null;
  };
  /**
   * Attached project environments, in attach order. A non-empty list makes the
   * suite environment-based: its runs resolve one of these instead of the
   * legacy selection above. Absent on older API deployments.
   */
  environmentIds?: string[];
  /** Suite-level execution config; null when none is pinned. */
  executionConfig: {
    /**
     * COMPUTED: the selection's `modelId`, else the stored bare id. Also
     * accepted on writes as a shorthand (the platform converts it).
     */
    model: string;
    systemPrompt: string;
    temperature: number;
    /**
     * The saved model choice behind `model`, including its effort. May be a
     * STORED legacy selection (`{ source: "legacy", modelId }`), which means
     * "own key only" — never MCPJam credits.
     */
    modelSelection?: RequestedModelSelection;
    /** `"backfill"` when a conversion (not a person) chose `modelSelection`. */
    modelSelectionOrigin?: "backfill";
  } | null;
  /** Host attachments (multi-host). */
  hosts: PlatformEvalSuiteHost[];
  schedule: PlatformEvalSuiteSchedule;
  /**
   * How many committed edits this suite has had, or `null` on a deployment
   * that does not record revisions.
   *
   * Send it back as `expectedRevisionNumber` on a PATCH to make that edit a
   * compare-and-set: an edit composed against a suite someone else has since
   * changed is refused with 409 having written nothing, instead of applying
   * half an intent over a document it no longer describes. Absent on older API
   * deployments.
   */
  revisionNumber?: number | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/** A suite's detail as vocabulary 1 (no header) returns it. */
export interface PlatformEvalSuiteDetail extends PlatformEvalSuiteDetailBase {
  settings: PlatformEvalSuiteSettings;
}

/**
 * A suite's detail as vocabulary 2 returns it — what a client constructed with
 * `evalVocabulary: 2` reads back from `getEvalSuite` and the suite writes.
 */
export interface PlatformEvalSuiteDetailV2 extends PlatformEvalSuiteDetailBase {
  settings: PlatformEvalSuiteSettingsV2;
}

/**
 * One committed edit to a suite's settings.
 *
 * The suite's history is the answer to "who changed this, and when" — a
 * question that was already recorded and had no reader. Rows carry NO
 * SNAPSHOTS: a page of whole suite configurations is a large payload for a list
 * nobody reads that way, and the before/after of one revision is a different
 * question with a different cost.
 */
export interface PlatformEvalSuiteRevision {
  id: string;
  /** Monotonic per suite. `revisionNumber` on the suite is the newest. */
  revisionNumber: number;
  /** Where the edit came from. `unattributed` is a write nothing claimed. */
  source:
    | "ui"
    | "api"
    | "cli"
    | "file_sync"
    | "import"
    | "system"
    | "unattributed";
  /** The user id, or `null` for a write with no human actor. */
  createdBy: string | null;
  /** A display name when one is resolvable; `null` otherwise. */
  createdByName: string | null;
  createdAt: number;
  /** The reason the author gave, when they gave one. */
  note: string | null;
  /** STORAGE field names, not public API paths. */
  changedFields: string[];
  /**
   * Shared by every revision one request produced, so a PATCH that edited the
   * settings and re-attached the environments reads as one change.
   */
  revisionGroupId: string | null;
  /**
   * Runs launched against this revision, CAPPED. The question is "did runs use
   * this", and the difference between 100 and 400 does not change the answer,
   * while counting them all would make the list cost grow with the history.
   */
  pinnedRunCount: number;
  /** True when `pinnedRunCount` hit the cap and is a floor, not a count. */
  pinnedRunCountCapped: boolean;
}

/**
 * `POST /eval-suites/from-file` — resolve or create a file-owned suite by
 * declared id. `created` is true on the first upload of that id in the
 * project; later uploads update the same suite.
 */
export interface PlatformFileOwnedEvalSuiteSynced {
  created: boolean;
  suite: PlatformEvalSuiteDetail;
}

export interface PlatformEvalCaseModel {
  /** COMPUTED: `selection.modelId`, else the stored bare id. */
  model: string;
  provider?: string;
  /**
   * The saved model choice behind `model` (source, connection,
   * `settings.reasoningEffort`). Absent when the case stores only a bare id
   * (an unlabelled row). May be a STORED legacy selection
   * (`{ source: "legacy", modelId, provider? }`): "own key only", never MCPJam
   * credits. On a `models` PATCH an entry that omits it keeps the existing
   * selection for that model; `null` (see {@link PlatformEvalCaseModelInput})
   * drops it.
   */
  selection?: RequestedModelSelection;
  /** `"backfill"` when a conversion (not a person) chose `selection`. */
  selectionOrigin?: "backfill";
}

/** A `models[]` entry on a case write. */
export interface PlatformEvalCaseModelInput {
  /** A bare id is accepted as a shorthand; the platform converts it. */
  model: string;
  provider?: string;
  /**
   * Must be FOR `model`. `null` drops the saved selection (PATCH only). A
   * stored legacy selection read back from a case may be sent back verbatim.
   */
  selection?: RequestedModelSelection | null;
}

/**
 * One authored test step — the unified test model (mirrors the inspector's
 * `shared/steps.ts` `TestStep`). Typed permissively at this boundary
 * (discriminated on `kind`); per-kind detail fields ride along.
 *
 * REPLACES the old per-case `kind` / `prompt` / `turns` / `expectedToolCalls`
 * / `renderCheck` projection (Phase 2.5 clean break).
 */
export interface PlatformEvalStep {
  id: string;
  kind: "prompt" | "toolCall" | "interact" | "assert";
  [field: string]: unknown;
}

/**
 * A single eval test case. The case body is an ordered `steps` array
 * (prompt / toolCall / interact / assert). Public-model shape; the route maps
 * to/from the internal case.
 */
/**
 * Everything a case says in the SAME words under both eval vocabularies. The
 * three fields whose name depends on the vocabulary — the legacy floor, the
 * exact count and the rule override — live on {@link PlatformEvalCase}
 * (vocabulary 1) and {@link PlatformEvalCaseV2} (vocabulary 2).
 */
export interface PlatformEvalCaseBase {
  judge?: CaseJudgeSettings;
  id: string;
  /**
   * The case's effective DECLARED id — what it answers to in a suite file, an
   * import, or a CLI argument. Absent on cases authored before declared
   * identity existed. Distinct from `id`, which is the platform row id the
   * per-case routes take as their path parameter.
   */
  declaredId?: string;
  title: string;
  /** Optional authored analytics grouping label; absent is unlabelled. */
  intent?: string;
  /** Authored case kind; absent means the editor derives it from matchOptions. */
  kind?: "capability" | "regression";
  /** Ordered test steps that define the case. */
  steps: PlatformEvalStep[];
  expectedOutput?: string;
  /**
   * Fraction of this case's trials that must pass, in [0, 1], overriding the
   * suite default. Absent means the case inherits it.
   *
   * Never derived from the suite's `minimumAccuracy`, which is a percent under
   * a different resolver.
   */
  passThreshold?: number;
  isNegative: boolean;
  scenario?: string;
  /** Execution models (plural — preserves compare behavior). */
  models: PlatformEvalCaseModel[];
  matchOptions?: PublicMatchOptions;
  suppressedSuiteStandardCheckIds?: string[];
  /**
   * The converter's CLAIM about this case, when it was imported rather than
   * authored here. ABSENT means natively authored — a different fact from
   * "imported, faithfulness unknown", and one nothing downstream can recover
   * once the two are conflated.
   */
  import?: PlatformEvalCaseImportClaim;
  /** Source of an AI-assisted Markdown case. */
  source?: CaseSource;
  /** What the run answers when a server asks a question mid-run. */
  inputAnswers?: InputAnswer[];
  /** What the run decides when the model calls a tool that needs approval. */
  toolApprovals?: ToolApproval[];
  /**
   * Whether a tool call that returns an error fails the case. False only
   * when the case turned it off.
   */
  failOnToolError?: boolean;
  createdAt: number | null;
  updatedAt: number | null;
}

/** A case as vocabulary 1 (no header) returns it. */
export interface PlatformEvalCase extends PlatformEvalCaseBase {
  /** Iterations to run per eval run (← internal runs). */
  iterations: number;
  /**
   * Trials this case runs under verdict policy 2, overriding the suite
   * default. Absent means the case inherits it.
   *
   * NOT a second spelling of `iterations`: that one is the legacy count, which
   * the legacy resolver reads as a FLOOR (`max(iterations, minimumIterations)`)
   * and which a policy-2 case still reports for compatibility. This one is
   * exact.
   */
  repetitions?: number;
  checks?: PublicCheckOverride;
}

/**
 * A case as vocabulary 2 (`x-mcpjam-eval-vocabulary: 2`) returns it — the
 * canonical spellings from `docs/evals-vocabulary-consolidation.md`.
 *
 * The three renamed fields are the same three facts as on
 * {@link PlatformEvalCase}: `legacyIterations` is vocabulary 1's `iterations`
 * (the legacy floor, stored as `runs`), `iterations` is vocabulary 1's
 * `repetitions` (the exact policy-2 count), `assertions` is `checks`.
 */
export interface PlatformEvalCaseV2 extends PlatformEvalCaseBase {
  /**
   * The legacy per-case count, which the legacy resolver reads as a FLOOR
   * (`max(legacyIterations, minimumIterations)`). Always reported, as
   * vocabulary 1's `iterations` is.
   */
  legacyIterations: number;
  /**
   * The exact number of iterations this case runs under verdict policy 2,
   * overriding the suite default. Absent means the case inherits it. Not a
   * spelling of `legacyIterations`: an exact count and a floor are two fields.
   */
  iterations?: number;
  /** The case's rule override; vocabulary 1's `checks`. */
  assertions?: PublicCheckOverride;
}

/**
 * What a converter CLAIMED about one imported case.
 *
 * `exact` is CONVERTER-CLAIMED exact: the converter says it applied a
 * structural mapping rule, cited in `note`. MCPJam has NOT verified semantic
 * equivalence and this field is not evidence that it did — user-facing copy
 * must say "claimed exact", never "verified" or "accepted".
 *
 * Claim-only in both directions. Who approved an approximation, when, and why
 * is a PER-RUN decision that lives on the run's frozen snapshot
 * ({@link PlatformImportApprovalReceipt}), never on the case: an approval
 * stored on a case would outlive the run it was granted for and the edit that
 * invalidated it.
 *
 * ALIASED to the suite-file contract's own type rather than restated. A claim a
 * converter writes into a file is exactly a claim the API carries, so a second
 * spelling here is only an opportunity for the two to disagree about what a
 * claim is — and the disagreement would surface at somebody's ingest, not ours.
 */
export type PlatformEvalCaseImportClaim = EvalSuiteFileCaseImport;

/**
 * One frozen approval of an approximated import, as the run recorded it.
 *
 * Every field here was written by the SERVER at launch. The launcher supplied
 * a case id and a reason; the actor and the timestamp were derived, and the
 * whole record was frozen into the run's own case snapshot. Reading it back
 * therefore tells you what was true at launch, which is the only question a
 * receipt can honestly answer — never what the case's current claim says.
 */
export interface PlatformImportApprovalReceipt {
  testCaseId: string;
  caseKey?: string;
  sourceCaseKey?: string;
  approvedBy: string;
  approvedAt: number;
  reason: string;
}

/** One reason a run's import evidence is incomplete. */
export interface PlatformImportEligibilityIssue {
  /** Stable machine-readable code from the platform. */
  code: string;
  testCaseId?: string;
  caseKey?: string;
  toolName?: string;
}

/**
 * Whether a run's imported cases carry evidence a gate may rely on.
 *
 * Computed by the platform from the run's OWN frozen snapshot, never from the
 * suite's current cases — those can be edited after the run, and recomputing
 * from them would let an edit retroactively change what a finished run is
 * allowed to prove.
 *
 * The three states are not two:
 *
 *   - `legacy` — the run contains no imported cases at all. Every pre-import
 *     run, and every native run forever. Gateable, behaviour unchanged.
 *   - `eligible` — imported cases, every one carrying a valid frozen decision.
 *   - `incomplete` — imported evidence that cannot be trusted. NOT a failure:
 *     the run is simply not gateable, and reporting it as a failed verdict
 *     would describe a server defect the run never observed.
 */
export interface PlatformImportEligibility {
  status: "legacy" | "eligible" | "incomplete";
  gateable: boolean;
  importedCaseCount: number;
  claimedExactCaseIds: string[];
  approvedApproximationCaseIds: string[];
  approvedApproximationReceipts: PlatformImportApprovalReceipt[];
  issues: PlatformImportEligibilityIssue[];
}

/** A note about a batch write that changes nothing about what was written. */
export interface PlatformEvalCaseWarning {
  /** Stable machine-readable code (e.g. `DUPLICATE_POLICY_COERCED`). */
  code: string;
  message: string;
}

/** One case a batch create authored. */
export interface PlatformEvalCaseBatchCreated {
  /** Position in the `cases` array that was sent. */
  index: number;
  /** Platform id — what the per-case routes take as their path parameter. */
  id: string;
  /** The effective declared id. On a replay this is the STORED case's. */
  declaredId?: string;
  title: string;
  /** True when an idempotent retry landed on an already-authored case. */
  replayed: boolean;
  warnings?: PlatformEvalCaseWarning[];
}

/** One case a batch create refused. Its siblings may still have committed. */
export interface PlatformEvalCaseBatchFailed {
  index: number;
  title?: string;
  declaredId?: string;
  /** Stable machine-readable code (e.g. `DUPLICATE_CASE_ID`). */
  code: string;
  message: string;
}

/**
 * The result of authoring several cases at once.
 *
 * Per-case failures are reported here rather than raised: a batch is a partial
 * outcome by design, and the cases in `created` were really written.
 */
export interface PlatformEvalCaseBatchResult {
  created: PlatformEvalCaseBatchCreated[];
  failed: PlatformEvalCaseBatchFailed[];
  /**
   * What duplicate policy actually applied. An unrecognized value coerces to
   * `block` and says so here — never silently.
   */
  duplicatePolicy: {
    requestedPolicy?: string;
    effectivePolicy: string;
    coerced: boolean;
  };
  warnings?: PlatformEvalCaseWarning[];
}

// ── Run comparison ───────────────────────────────────────────────────────────
//
// The public projection of the backend's run diff. Three naming decisions are
// load-bearing and deliberate:
//
//   1. The internal diff's top-level `scores` is run-summary COUNTERS, and it
//      collides by name with score-contract data. On this wire it is
//      `passSummary`, and the word "scores" appears only inside
//      `scoreContract` / `scoreDeltas`.
//   2. `traceBlobIds` never crosses this boundary. The internal diff carries
//      `_storage` ids; the DTO whitelist drops them.
//   3. New rate fields are FRACTIONS and carry no `Percent` in the name. The
//      one legacy percent field keeps its name so nobody mistakes it.

/** A base/compare pair with its delta. Rates in these are fractions. */
export interface PlatformNumericDiff {
  base: number | null;
  compare: number | null;
  delta: number | null;
  percentDelta: number | null;
}

export type PlatformCompareCaseStatus =
  | "unchanged_passed"
  | "unchanged_failed"
  | "regressed"
  | "fixed"
  | "new_case"
  | "removed_case"
  | "changed";

export interface PlatformScoreContractSide {
  evaluationConfigHash: string | null;
  /** `null` means NO verdict — treat it exactly like `"invalid"` for gating. */
  scoreIntegrity: "valid" | "invalid" | null;
  scoredIterations: number;
  quarantinedIterations: number;
}

export interface PlatformScoreContractScorer {
  scorerId: string;
  gating: boolean;
  deterministic: boolean;
  /** Same id, different definition hash — the two sides did not measure alike. */
  definitionChanged: boolean;
  passRate: PlatformNumericDiff;
  meanValue: PlatformNumericDiff;
  errorCount: { base: number; compare: number };
}

/**
 * `ResolvedScoreDefinition` as the PUBLIC API returns it.
 *
 * Declared here so `openapi-types-parity` can pin it against the published
 * schema — which is the point: `role` is the field the vocabulary negotiation
 * projects, and without a twin to compare against, the published enum and the
 * one the boundary actually serves could drift apart silently.
 *
 * `role` carries the WIRE spelling, not the effective one. A response says
 * `"gating"` unless the request sent `x-mcpjam-eval-vocabulary: 2`; only then
 * does it say `"required"`. A reader compares with `isRequiredRole`, never a
 * literal.
 */
export interface PlatformResolvedScoreDefinition {
  scorerId: string;
  idSource: "explicit" | "generated" | "platform";
  scorerVersion: string;
  implementationHash: string;
  label?: string;
  deterministic: boolean;
  passThreshold: number;
  role: "gating" | "advisory" | "required";
  onError: "fail" | "ignore";
  onSkipped: "fail" | "ignore";
  model?: string;
  scope?: Record<string, unknown>;
}

export interface PlatformScoreContractDiff {
  base: PlatformScoreContractSide;
  compare: PlatformScoreContractSide;
  evaluationConfigChanged: boolean;
  scorers: PlatformScoreContractScorer[];
}

export interface PlatformCaseScoreSide {
  status: "scored" | "error" | "skipped" | "not_applicable";
  value: number | null;
  passed: boolean | null;
}

export interface PlatformCaseScoreDelta {
  scorerId: string;
  gating: boolean;
  deterministic: boolean;
  definitionChanged: boolean;
  base: PlatformCaseScoreSide | null;
  compare: PlatformCaseScoreSide | null;
  value: PlatformNumericDiff;
}

/**
 * Cost coverage for one side of a comparison.
 *
 * Travels with the cost rather than beside it: a 40% drop across full
 * coverage is a regression signal, and the same 40% with half the compare
 * side unpriced is an artifact of what we managed to price.
 */
export interface PlatformCostCoverageSide {
  costed: number;
  total: number;
}

export interface PlatformCostCoverage {
  base: PlatformCostCoverageSide;
  compare: PlatformCostCoverageSide;
}

export interface PlatformRunCompareCaseSide {
  outcome: "passed" | "failed" | "absent";
  /** Iteration ids are public; `traceBlobIds` are NOT and never appear here. */
  iterationIds: string[];
  representativeIterationId: string | null;
  error: string | null;
}

export interface PlatformRunCompareCase {
  caseKey: string;
  title: string;
  status: PlatformCompareCaseStatus;
  /** The scenario's own config (prompt, steps, expectations) changed. */
  configChanged: boolean;
  /** This case's evaluation config changed. */
  evaluationConfigChanged: boolean;
  scoreDeltas: PlatformCaseScoreDelta[];
  base: PlatformRunCompareCaseSide;
  compare: PlatformRunCompareCaseSide;
  /** Per-case cost, with the coverage that produced it. Optional for the
   * same reason as the run-level block above. */
  metrics?: {
    estimatedCostUsd: PlatformNumericDiff;
    /**
     * OPTIONAL for the same reason it is optional at the run level, and the
     * projection omits it on the same condition: a deployment predating cost
     * coverage sends no block, and absence means "no opinion", never "fully
     * covered". Declaring it required here would promise typed consumers a
     * field the wire does not always carry.
     */
    costCoverage?: PlatformCostCoverage;
  };
}

export interface PlatformRunCompareSide {
  id: string;
  runNumber: number;
  result: string;
  createdAt: number;
  completedAt: number | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
  } | null;
  environment?: { id: string; name: string | null };
  client?: { name: string };
  effectiveModelId?: string;
  modelSource?: "client_default" | "override" | "case";
}

/**
 * The compare wire.
 *
 * There is deliberately NO `baseline_not_found` member. A missing baseline
 * arrives as a thrown `PlatformApiError` (404 with
 * `details.reason === "BASELINE_NOT_FOUND"`), so a caller that forgets to
 * handle it fails loudly instead of reading fields off a union member it never
 * narrowed.
 */
export interface PlatformRunCompare {
  suite: { id: string; name: string };
  baseline: {
    policy:
      | "previous_completed"
      | "previous_completed_same_environment"
      | "run"
      | "commit_sha";
    baseRunId: string;
    /**
     * The source SHA that was pinned, echoed back for the `commit_sha` policy
     * only. Recorded alongside `baseRunId` rather than instead of it: a gate's
     * audit trail needs both the SHA the caller asked for and the run it
     * actually resolved to.
     */
    baseCommitSha?: string;
    /**
     * Present ONLY when uniqueness could NOT be established — the SHA matched
     * several eligible runs, or the bounded lookup saturated so older eligible
     * ones may exist beyond it. **Absent means unambiguous**; do not default
     * it to 1.
     */
    matchCount?: number;
    /**
     * `matchCount` is a FLOOR, not a total — including when it reads 1. Render
     * it WITH its count or not at all: a truncated count shown alone asserts a
     * uniqueness nobody checked.
     */
    matchCountTruncated?: boolean;
  };
  baseRun: PlatformRunCompareSide;
  compareRun: PlatformRunCompareSide;
  /** Saved environment differences for organizations with the Evals preview enabled. */
  environmentSummary?: {
    client: "same" | "changed" | "unknown";
    model: "same" | "changed" | "unknown";
    serverVersions: "same" | "changed" | "unknown";
    skillPins: "same" | "changed" | "unknown";
    accounts: "redacted" | "unknown";
  };
  /**
   * Run-summary counters — NOT score-contract data. Named `passSummary` here
   * precisely because the internal field is called `scores` and the collision
   * is a live foot-gun.
   */
  passSummary: {
    passRatePercent: PlatformNumericDiff;
    total: PlatformNumericDiff;
    passed: PlatformNumericDiff;
    failed: PlatformNumericDiff;
  };
  metrics: {
    wallDurationMs: PlatformNumericDiff;
    totalTokens: PlatformNumericDiff;
    estimatedCostUsd: PlatformNumericDiff;
    /**
     * How many iterations on each side actually contributed a cost.
     *
     * OPTIONAL because a deployment predating cost coverage answers without
     * it, and absence must not read as "fully covered" — a gate that assumed
     * so would judge a cost regression on a partial sum from an older
     * platform. `undefined` means the deployment has no opinion; a present
     * block with `costed < total` means it does and the answer is partial.
     */
    costCoverage?: PlatformCostCoverage;
  };
  scoreContract: PlatformScoreContractDiff;
  /**
   * Which skills changed between the two runs — the configuration attribution
   * that usually explains the case-level differences beside it.
   *
   * Three states, and they mean different things:
   *   - a section — these skills changed (or none did, with a count);
   *   - `null` — NEITHER run recorded pinned skills, so there is nothing to
   *     say; an empty section would claim no skills were involved;
   *   - ABSENT — the deployment answering predates skill attribution entirely.
   *     Optional for that reason: a client cannot assume every backend it talks
   *     to has this, and a required field would make old responses unusable.
   */
  skills?: PlatformRunCompareSkills | null;
  cases: PlatformRunCompareCase[];
}

/** Delivery channel a pinned skill reached a run through. */
export type PlatformRunCompareSkillChannel =
  | "host"
  | "environment"
  | "plugin"
  | "mcp-server";

/** One skill's identity + content fingerprint on one side of a comparison. */
export interface PlatformRunCompareSkillSide {
  contentHash: string;
  /** Complete-artifact hash; present only when supporting files diverge it. */
  aggregateHash?: string;
  /** Authored-skill revision, when the run recorded one. */
  versionNumber?: number;
  /** MCP-captured revision, when the run recorded one. */
  serverSkillVersionNumber?: number;
}

export interface PlatformRunCompareSkillChange {
  /** Stable match key; opaque, safe for list keys and dedupe. */
  key: string;
  name: string;
  /** Namespaced runtime address for a plugin-channel skill. */
  modelRef?: string;
  channels: PlatformRunCompareSkillChannel[];
  kind: "added" | "removed" | "changed";
  /** Renamed between the runs — matched as ONE skill by its logical id. */
  renamedFrom?: string;
  base?: PlatformRunCompareSkillSide;
  compare?: PlatformRunCompareSkillSide;
  /**
   * `v3 → v4`, present only when BOTH sides recorded a revision number. A
   * change with no delta is a real content change whose revisions are unknown
   * (one side predates versioning) — not a smaller change.
   */
  versionDelta?: string;
}

export interface PlatformRunCompareSkills {
  base: { excluded: boolean; count: number };
  compare: { excluded: boolean; count: number };
  /** Added / removed / changed only, changed first. Unchanged are counted. */
  changes: PlatformRunCompareSkillChange[];
  unchangedCount: number;
}

export interface PlatformEvalSuiteDeleted {
  id: string;
  deleted: true;
}

export interface PlatformEvalCaseDeleted {
  id: string;
  deleted: true;
}

// ── Clients ──────────────────────────────────────────────────────────────────
//
// A **Client** is the product noun: a named, reusable configuration that
// defines how MCPJam connects to and talks to your MCP servers. The
// `PlatformHost*` types below it are the DEPRECATED shapes the `/hosts` alias
// still returns. They are separate interfaces, not aliases of these, because
// the two surfaces genuinely differ in their fields — see the note on
// `PlatformHost`.

/**
 * What a config edit to a client would follow.
 *
 * These are the DURABLE consumers that re-resolve the client's current config.
 * Past runs, per-turn traces and pinned eval-suite snapshots hold a config id
 * and do not follow an edit. Direct playground / client-chat use follows it and
 * has no row to count, which is why it is described in prose by the surfaces
 * that quote these numbers rather than folded into one of them.
 */
export interface PlatformClientImpact {
  liveEnvironmentCount: number;
  scenarioAttachmentCount: number;
  activeLegacyJourneyCount: number;
}

/** A client in a project (list projection). */
export interface PlatformClient {
  id: string;
  name: string;
  /**
   * ID of the content-addressed config this client points at, and the
   * concurrency token every write takes. Content addressed, so the same id
   * means byte-identical settings.
   */
  configId: string;
  modelId: string;
  serverCount: number;
  /** Product ownership of the row (null for untagged). Never an auth signal. */
  ownerScope: Record<string, unknown> | null;
  hasComputer: boolean;
  /**
   * The project's default client: the one an eval run uses when it names
   * none. At most one per list. Absent from an older server.
   */
  isDefault?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Full client detail, including the resolved config DTO and its read-backs. */
export interface PlatformClientDetail {
  /** Saved configuration revision, read atomically with config. */
  versionId?: string;
  versionNumber?: number;
  id: string;
  name: string;
  /** The concurrency token — see {@link PlatformClient.configId}. */
  configId?: string;
  /** Resolved client-config v2 DTO (model, capabilities, hostContext, …). */
  config: Record<string, unknown>;
  ownerScope: Record<string, unknown> | null;
  hasComputer?: boolean;
  createdAt?: number;
  updatedAt?: number;
  /** What a config edit would follow. */
  impact?: PlatformClientImpact;
}

export interface PlatformClientDeleted {
  id: string;
  deleted: true;
}

/**
 * @deprecated A host in a project, as the `/hosts` alias returns it. Use
 * {@link PlatformClient}.
 *
 * NOT a type alias of `PlatformClient`, deliberately. `/hosts` returns
 * `hostConfigId` where `/clients` returns `configId`, and carries none of the
 * read-backs — so an alias would be a compile-time lie about a runtime shape,
 * and every existing caller reading `hostConfigId` would start failing
 * typecheck for a field the deprecated route still sends.
 */
export interface PlatformHost {
  id: string;
  name: string;
  hostConfigId: string;
  modelId: string;
  serverCount: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * @deprecated Full host detail as the `/hosts` alias returns it. Use
 * {@link PlatformClientDetail}, which also carries `configId` and `impact`.
 */
export interface PlatformHostDetail {
  id: string;
  name: string;
  /** Resolved host-config v2 DTO (model, capabilities, hostContext, …). */
  config: Record<string, unknown>;
}

/** @deprecated Use {@link PlatformClientDeleted}. */
export interface PlatformHostDeleted {
  id: string;
  deleted: true;
}

// ── Project Environments ─────────────────────────────────────────────────────
//
// A named, project-scoped, live-editable execution bundle that eval suites and
// journeys run against: one host, an optional standalone server group, an
// optional pinned skill selection, and optional pinned plugin versions.
//
// NOT a `PlatformImage` (a Computer sandbox base image), and not the eval-suite
// `environment` servers bag — this is the concept that owns the word.
//
// Environments are REVISIONED for optimistic concurrency: every mutation takes
// the `expectedRevision` you last read, and a stale value is rejected with 409
// CONFLICT rather than clobbering a concurrent edit.

/**
 * An explicit, pinned skill selection. Empty lists are rejected — clear the
 * field (`null` on update) to mean "no pinned skills".
 */
export interface PlatformEnvironmentSkillSelection {
  mode: "explicit";
  skillIds: string[];
  /**
   * EXACT-version overlay. At most one entry per selected skill; a selected
   * skill with no entry resolves "Latest" — its current revision, read when the
   * run starts, which is what every environment did before pins existed and
   * what omitting this field still means.
   *
   * Pin a version to hold an environment at a known revision — the way two
   * environments run two revisions of one skill side by side for a comparison.
   */
  versionPins?: PlatformEnvironmentSkillVersionPin[];
}

export interface PlatformEnvironmentSkillVersionPin {
  skillId: string;
  versionId: string;
}

export interface PlatformEnvironment {
  id: string;
  projectId: string;
  name: string;
  description?: string;
  hostId: string;
  /** Set only when the environment pins a standalone server group. */
  serverAttachmentId?: string;
  /**
   * The environment's model OVERRIDE, if it sets one.
   *
   * ABSENT means the environment INHERITS the model pinned by its host — not
   * that it has no model. To learn what will actually run, resolve the
   * environment and read `effectiveModelId`.
   */
  modelId?: string;
  /**
   * The saved selection behind `modelId` (whose credentials run it, and
   * `settings.reasoningEffort`). Absent for an unlabelled bare id or an
   * inheriting environment. May be a STORED legacy selection
   * (`{ source: "legacy", modelId }`): "own key only", never MCPJam credits.
   * When present, `modelId` is computed from it.
   */
  modelSelection?: RequestedModelSelection;
  /** `"backfill"` when a conversion (not a person) chose `modelSelection`. */
  modelSelectionOrigin?: "backfill";
  skillSelection?: PlatformEnvironmentSkillSelection;
  secretSelection?: PlatformEnvironmentSecretSelection;
  /**
   * Pinned plugin VERSIONS. Narrow by design: a version is pinnable only when
   * its plugin is installed and enabled, the version is `ready`, at most one
   * version per plugin is pinned, and none of its skills carry supporting
   * files. Not a general-purpose plugin list.
   */
  pluginVersionIds?: string[];
  /**
   * Sandbox-image pin: a `PlatformImage` id this environment's reproducibility
   * runs boot a fresh sandbox from. Must be a project-shared image (personal
   * drafts are rejected — promote first). Applies to eval runs today.
   */
  sandboxImageId?: string;
  /** Pass back as `expectedRevision` on the next mutation. */
  revision: number;
  /** Archived environments cannot be edited or launched until restored. */
  archived: boolean;
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * An UNNAMED, content-addressed environment: a composed client/model/computer/
 * skills stack, not a saved entry in the project's environment list.
 *
 * Its own type rather than `PlatformEnvironment` with a nullable name, because
 * `PlatformEnvironment.name` is a required string and every listing filters
 * ad-hoc rows out precisely so that promise holds. Widening it would break
 * readers who trusted it, for a row they never asked to see.
 */
export interface PlatformAdhocEnvironment {
  id: string;
  projectId: string;
  /** Always `null` — an ad-hoc environment is unnamed by construction. */
  name: null;
  /** Always `true`. Present so a reader never has to infer it from the null. */
  adhoc: true;
  description?: string;
  hostId: string;
  serverAttachmentId?: string;
  /** See `PlatformEnvironment.modelId` — absent means "inherit the host's". */
  modelId?: string;
  /** See `PlatformEnvironment.modelSelection`. */
  modelSelection?: RequestedModelSelection;
  /** See `PlatformEnvironment.modelSelectionOrigin`. */
  modelSelectionOrigin?: "backfill";
  skillSelection?: PlatformEnvironmentSkillSelection;
  secretSelection?: PlatformEnvironmentSecretSelection;
  pluginVersionIds?: string[];
  sandboxImageId?: string;
  /** Pass back as `expectedRevision` when promoting it with a name. */
  revision: number;
  archived: boolean;
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * The result of ensuring a composed stack exists.
 *
 * `created` distinguishes "this call minted the row" from "the same stack was
 * already ensured", which is the only way a caller can tell a first compose
 * from a repeat — the status line cannot, because get-or-create answers 200
 * either way.
 */
export interface PlatformAdhocEnvironmentEnsured {
  environment: PlatformAdhocEnvironment;
  created: boolean;
}

/**
 * The composed stack itself: the same execution axes a named environment
 * carries, minus the name. Content-addressed server-side, so the same stack
 * always resolves to the same environment.
 */
export interface PlatformAdhocEnvironmentBody {
  /** Check the explicit override against hosted and organization models before Swarm launch. */
  validateSwarmModel?: boolean;
  serverSelection?: { mode: "none" };
  hostId: string;
  serverAttachmentId?: string;
  modelId?: string;
  /** Saved selection behind `modelId`; needs `modelSelections` capability. */
  modelSelection?: RequestedModelSelection;
  skillSelection?: PlatformEnvironmentSkillSelection;
  secretSelection?: PlatformEnvironmentSecretSelection;
  pluginVersionIds?: string[];
  sandboxImageId?: string;
}

/**
 * The outcome of appending one environment to a suite's attachments.
 *
 * `attached: false` means it was ALREADY there — a no-op, not a failure, which
 * is what lets a retried compose-and-run converge.
 */
export interface PlatformEvalSuiteEnvironmentAttached {
  suiteId: string;
  attached: boolean;
  /** The suite's attachments after the call, in attach order. */
  environmentIds: string[];
}

/** Promote an ad-hoc environment to a named one, in place. */
export interface PlatformEnvironmentNameBody {
  /** The revision you last read. Stale ⇒ 409 CONFLICT. */
  expectedRevision: number;
  name: string;
  description?: string;
}

export interface PlatformEnvironmentCreateBody {
  name: string;
  description?: string;
  hostId: string;
  serverAttachmentId?: string;
  /** Model to run instead of the host's; omit to inherit the host's. */
  modelId?: string;
  /**
   * Saved selection behind `modelId` (source, connection, effort). Must be FOR
   * `modelId`; sent alone it pins its own model. Needs the `modelSelections`
   * capability.
   */
  modelSelection?: RequestedModelSelection;
  skillSelection?: PlatformEnvironmentSkillSelection;
  secretSelection?: PlatformEnvironmentSecretSelection;
  pluginVersionIds?: string[];
  /** Project-shared `PlatformImage` id to pin; omit for the default image. */
  sandboxImageId?: string;
}

/**
 * Update body. Three-state on the clearable fields: omit to leave unchanged,
 * pass `null` to CLEAR, pass a value to set. An empty array is rejected — it is
 * not a way to clear.
 */
export interface PlatformEnvironmentUpdateBody {
  /** Required: the revision you last read. Stale ⇒ 409 CONFLICT. */
  expectedRevision: number;
  name?: string;
  /** An empty string clears the description. */
  description?: string;
  hostId?: string;
  serverAttachmentId?: string | null;
  /**
   * New model override, or `null` to CLEAR it and fall back to the host's
   * model. Omit to leave unchanged. An empty string is rejected — it is not a
   * way to clear.
   */
  modelId?: string | null;
  /** New saved selection, or `null` to clear it (the bare `modelId` stays). */
  modelSelection?: RequestedModelSelection | null;
  skillSelection?: PlatformEnvironmentSkillSelection | null;
  /**
   * New credential grant, or `null` to REVOKE it entirely. Omit to leave
   * unchanged. `[]` is rejected: an accidental empty array that read as "remove
   * every credential" would break a workflow with no error to look at.
   */
  secretSelection?: PlatformEnvironmentSecretSelection | null;
  pluginVersionIds?: string[] | null;
  /** New sandbox-image pin, or null to clear it. Omit to leave unchanged. */
  sandboxImageId?: string | null;
}

/**
 * What this deployment's environment surface supports.
 *
 * FOR VERSION SKEW, not feature flagging. The SDK ships independently of the
 * backend, so a client that would send `modelId` must first confirm the
 * deployment accepts it — an unknown field is a hard validator error there, not
 * a silently ignored one. A deployment too old to answer reports `false` for
 * everything.
 */
export interface PlatformEnvironmentCapabilities {
  /** `modelId` is accepted on create and update. */
  modelOverrides: boolean;
  /** Environment cells may vary by model on one host (the compare grid). */
  modelMatrix: boolean;
  /**
   * `modelSelection` is accepted on create / update / ad-hoc, so an
   * environment can carry a saved selection (source, connection, effort).
   * Absent/false on older backends, which reject the unknown field — probe
   * this before sending one.
   */
  modelSelections?: boolean;
  /**
   * `startTestSuiteRun` accepts `ephemeralEnvironment` — a project-scoped
   * env may launch without suite membership. Absent/false on older backends.
   */
  ephemeralEnvironmentLaunch?: boolean;
  /**
   * `skillSelection.versionPins` / `serverSkillSelection.versionPins` are
   * accepted, and a pinned revision survives into run snapshots. Absent/false
   * on older backends, which reject the unknown field outright — so probe this
   * before offering a version picker. Optional, so an older backend's response
   * still parses.
   */
  skillVersionPins?: boolean;
  /**
   * `secretSelection` is accepted on create / update / ad-hoc materialization,
   * so an environment can carry a credential grant. Absent/false on older
   * backends, which reject the unknown field with a validator error naming
   * nothing the caller can act on — so probe this before sending a grant.
   *
   * Optional, so an older backend's response still parses. Note that the
   * backend must PUBLISH this for a client to offer the field: a deployment
   * that supports secret grants but predates the flag reports absence, which
   * a strict client reads as "not supported". That is the intended reading —
   * the flag is the contract — and it is why the backend half ships first.
   */
  secretGrants?: boolean;
}

/** Body for the archive/restore sub-actions — the precondition only. */
export interface PlatformEnvironmentRevisionBody {
  expectedRevision: number;
}

/**
 * What an environment resolves to right now: the host's current config, the
 * closed server set, and the pinned plugin versions. The same resolution an
 * eval run performs, exposed so an external runner can connect the exact set
 * before launching.
 */
export interface PlatformEnvironmentResolved {
  environment: { id: string; name: string; revision: number };
  hostId: string;
  hostName: string;
  /** The host's config at resolve time — hosts rotate configs live. */
  hostConfigId: string;
  /** The environment's stored override, when it sets one. */
  modelId?: string;
  /**
   * The model this environment WILL RUN — the override if it has one, else the
   * host config's. Always present on a successful resolve: an environment with
   * no model anywhere cannot be resolved for launch at all, and fails with a
   * 409 carrying `details.reason: "environment_model_required"`.
   *
   * Optional in the type only for deploy skew, where the backend predates the
   * field.
   */
  effectiveModelId?: string;
  /** Which of the two supplied {@link effectiveModelId}. */
  modelSource?: "environment" | "host";
  serverAttachmentId?: string;
  /** The closed NON-plugin server set. */
  selectedServerIds: string[];
  /**
   * `selectedServerIds` plus the servers contributed by pinned plugin
   * versions — the set a run actually connects. Identical to
   * `selectedServerIds` when the environment pins no plugins.
   */
  effectiveServerIds: string[];
  pluginVersions: Array<{
    pluginId: string;
    pluginVersionId: string;
    name: string;
    bundleHash: string;
  }>;
  /** Connectable projection of `effectiveServerIds`, healed to live servers. */
  servers: Array<{ serverId: string; name: string }>;
  /** The environment's sandbox-image pin, when set (and the backend is new
   *  enough to carry it through the resolve). */
  sandboxImageId?: string;
}

// ── Cloud Skills ─────────────────────────────────────────────────────────────
//
// An authored SKILL.md stored in Convex. Environments pin them by id
// (`skillSelection.skillIds`) and eval runs pin them with `--compose-skill`,
// so the id is the load-bearing value — and this READ-ONLY surface is the only
// programmatic way to obtain one. Authoring stays on the app's `/api/web`
// surface behind the `skills-enabled` beta gate.

/**
 * Which PROJECT SECRETS a run launched from this environment receives.
 *
 * Ids only. The environment is the GRANT BOUNDARY: no selection means no
 * secrets, and there is no "all of them" mode — a credential is granted
 * deliberately, per environment.
 *
 * Deliberately simpler than `PlatformEnvironmentSkillSelection`: no version
 * pins, because a secret has exactly one current value and "pin the previous
 * value" is the opposite of what rotation is for.
 *
 * Membership is not the same as delivery. A `sharing: "user"` secret selected
 * here reaches ONLY sessions its owner started; every other member's run of
 * this environment silently does not receive it. That rule is checked live at
 * launch, so revoking someone's access does not require editing every
 * environment that names their secret.
 */
export interface PlatformEnvironmentSecretSelection {
  mode: "explicit";
  secretIds: string[];
}

/** Why a skill cannot be pinned into an environment's `skillSelection`. */
export type PlatformSkillPinnability =
  | { ok: true }
  | { ok: false; reason: string };

/** One skill visible to the caller: project-shared, or their own draft. */
export interface PlatformProjectSkill {
  id: string;
  projectId: string;
  /** Load-bearing identity: the on-box dir name and `loadSkill(name)` arg. */
  name: string;
  description: string;
  /** `project` = shared with the org (the only kind an environment may pin). */
  sharing: "user" | "project";
  isOwner: boolean;
  /** Drift key folding in the body and any supporting files. */
  aggregateHash: string;
  provenance?: string;
  /**
   * Whether this skill may be pinned. Absent on older backends — treat absent
   * as UNKNOWN, never as `{ok:true}`: a skill with supporting files or extra
   * frontmatter is rejected at save time, and guessing would just move the
   * failure later.
   */
  pinnability?: PlatformSkillPinnability;
  createdAt: number;
  updatedAt: number;
}

/** One skill with its SKILL.md body (frontmatter stripped). */
export interface PlatformProjectSkillDetail extends PlatformProjectSkill {
  content: string;
}

// ── Agent Plugins ────────────────────────────────────────────────────────────
//
// A plugin bundle (agent-plugins.org format) imported into a project. Each
// immutable VERSION materializes MCP servers and skills as ordinary project
// rows; environments pin `pluginVersionIds` to run them. This surface is
// READ-ONLY — import, activate, enable/disable and uninstall stay in the app.

/** One live (installed, non-uninstalled) plugin in a project. */
export interface PlatformPlugin {
  id: string;
  projectId: string;
  /** Normalized plugin name — the namespace its skills load under. */
  name: string;
  displayName?: string;
  description?: string;
  /** Disabled plugins keep their versions but resolve for no run. */
  enabled: boolean;
  /** The version environment pins default to; absent before first activate. */
  activeVersionId?: string;
  createdAt: number;
  updatedAt: number;
}

/** Per-component tallies of one imported version. `apps` counts preserved
 *  `.app.json` metadata entries only (no runtime effect). */
export interface PlatformPluginComponentCounts {
  skills: number;
  servers: number;
  apps: number;
  assets: number;
  unsupported: number;
}

/** One MCP server a plugin version declares, with its materialized row. */
export interface PlatformPluginServerComponent {
  componentId: string;
  /** Stable key within the version (normalized server map key). */
  componentKey: string;
  declaredName: string;
  /** Where the component can execute; `local`/`computer` never run hosted. */
  placement: "remote" | "local" | "computer";
  /** Declared auth timing: setup right after import, or on first use. */
  authenticationPolicy: "on_install" | "on_use";
  /** The project server row this component materialized as. */
  materializedServerId: string;
}

/** One skill a plugin version declares, with its materialized row. */
export interface PlatformPluginSkillComponent {
  componentId: string;
  componentKey: string;
  declaredName: string;
  /** Namespaced model-facing reference: `<plugin-name>/<skill-name>`. */
  modelRef: string;
  materializedSkillId: string;
}

/** One immutable imported version with its component projections. */
export interface PlatformPluginVersion {
  id: string;
  pluginId: string;
  /** `manifest.version` — metadata only; `bundleHash` is the identity. */
  declaredVersion?: string;
  bundleHash: string;
  manifestHash?: string;
  /** Only `ready` versions resolve at runtime or serve bundle bytes. */
  status: "staging" | "ready" | "invalid";
  componentCounts: PlatformPluginComponentCounts;
  servers: PlatformPluginServerComponent[];
  skills: PlatformPluginSkillComponent[];
  createdAt: number;
  readyAt?: number;
}

// ── Sandbox images ───────────────────────────────────────────────────────────
//
// A project's custom Computer base image: a blueprint plus its builds. Named
// "image" (the OCI term) and NOT "environment" — a Project Environment is an
// unrelated concept (a client + server group + skill/plugin bundle that suites
// and journeys run against), and it owns that word.

export interface PlatformImageBuild {
  id: string;
  status: "queued" | "building" | "ready" | "failed";
  provider: "e2b" | "stub";
  e2bBuildId?: string;
  baseImageDigests: string[];
  logPreview?: string;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

/** A project's custom Computer sandbox image (its blueprint + latest build).
 * The list and detail routes return the same shape. */
export interface PlatformImage {
  id: string;
  projectId: string;
  name: string;
  blueprint: string;
  contentHash: string;
  sharing: "user" | "project";
  isOwner: boolean;
  currentBuild: PlatformImageBuild | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlatformImageDeleted {
  id: string;
  deleted: true;
}

/** Result of linting blueprint YAML via `POST …/images/validate`. Always
 * HTTP 200 — `ok: false` is a successful lint with structured errors. */
export type PlatformImageBlueprintValidation =
  | { ok: true; baseImageDigest: string }
  | { ok: false; errors: { path: string; message: string }[] };

/** `POST …/build` is async (202): the build runs in the background — poll the
 * builds list for status. */
export interface PlatformImageBuildStarted {
  id: string;
  buildId: string;
  reused: boolean;
}

export interface PlatformComputerAttached {
  imageId: string;
  computerId: string;
  status: string;
}

export interface PlatformComputerReset {
  projectId: string;
  reset: boolean;
}

/** `200` response of `POST /eval-suites/{id}/cases/generate`. */
export interface PlatformEvalCasesGenerated {
  /** The backend LLM that authored the cases — NOT the case execution model. */
  generationModel: string;
  created: PlatformEvalCase[];
  counts: { normal?: number; negative?: number };
  /** Drafts that were generated but failed to persist (never silently dropped). */
  skipped?: Array<{ title: string; error: string }>;
}

/**
 * The reply to an import. Same shape as generation, because both finish the
 * same authoring job.
 *
 * `reviewUrl` appears only when something was skipped: it opens the app's
 * Import page on exactly those drafts, so a person can finish one case without
 * the caller re-sending — and paying for — the whole document.
 */
export interface PlatformEvalCasesImported extends PlatformEvalCasesGenerated {
  reviewUrl?: string;
}

/** What produced a stored cost, or why there is none. */
export interface PlatformEvalIterationCostBasis {
  status: "not_reported" | "provider_reported" | "estimated";
  source?: "gateway_pricing" | "sdk_runner";
  modelId?: string;
  inputUsdPerToken?: number;
  outputUsdPerToken?: number;
  cachedInputUsdPerToken?: number;
  pricingRefreshedAt?: number;
  reason?: "no_pricing" | "no_tokens" | "harness_mixed_models";
}

export interface PlatformEvalIterationUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  /** Absent means NO COST WAS OBSERVED. Never treat it as zero. */
  estimatedCostUsd?: number;
  cacheHit?: boolean;
  costBasis?: PlatformEvalIterationCostBasis;
  [key: string]: unknown;
}

/** Why MCPJam's infrastructure, not the server under test, failed a trial. */
export interface PlatformEvalInfraError {
  /**
   * `provider_unavailable`, `rate_limited`, `capacity`, `auth`,
   * `account_limit`, `configuration` or `sandbox`. Typed as a
   * string so a class added later still reads.
   */
  class: string;
  /** `model`, `sandbox` or `platform`. */
  layer: string;
  /** Whether the failure looked transient. Advisory. */
  retryable: boolean;
  /** The producer's structured code, when it sent one. */
  code?: string;
  /** The upstream HTTP status, when there was one. */
  httpStatus?: number;
  /**
   * The next step a credit refusal named (`account_limit` only). Read it
   * through `parseCreditRecovery`; an older deployment omits it.
   */
  recovery?: CreditRecovery;
}

export interface PlatformEvalIterationOrigin {
  sourceSessionId: string;
  goalRunId: string;
  personaName: string;
  goal: string;
}

export interface PlatformEvalIterationOriginResult {
  /** The verified import origin, when the caller may still read it. */
  origin: PlatformEvalIterationOrigin | null;
}

export interface PlatformEvalIteration {
  id: string;
  /**
   * The STORED case row's database id. Distinct from `caseId` below and never
   * interchangeable with it: this one exists for every case the platform
   * persisted, changes if the case is recreated, and means nothing outside this
   * deployment.
   */
  testCaseId: string | null;
  /**
   * The case's SDK-DECLARED id, when the run recorded one.
   *
   * Read from the iteration's frozen `testCaseSnapshot`, so it is the id the
   * suite declared AT RUN TIME — the durable, author-chosen identity that
   * survives a case being recreated. ABSENT on a UI-authored case (which never
   * declared one) and on runs predating declared ids; absence is not an error.
   *
   * NOT a join key into `verdictSummary.cases[].caseId`, which is a separately
   * ENCODED identity the platform mints from whichever spelling a given run
   * knew. Matching one against the other attaches a trial to the wrong case
   * aggregate.
   */
  caseId?: string;
  title: string | null;
  iterationNumber: number;
  /**
   * LIFECYCLE, not verdict: `pending`, `running`, `completed`, `failed`,
   * `cancelled`, `timed_out`, `setup_failed`, `skipped`, `left_recording`.
   *
   * A normally-executed trial that graded badly is `completed` with
   * `result: "failed"` — reading `status === "failed"` as "the case failed"
   * counts harness noise as server defects. `setup_failed` (environment never
   * came up) and `skipped` (deliberately not run) are the two states an older
   * deployment cannot emit. `left_recording` failed after the run met a
   * question or approval its recording didn't cover; its `result` is `failed`,
   * but no rate or gate counts it.
   */
  status: string;
  /** Task verdict once terminal: `"passed" | "failed" | null`. */
  result: string | null;
  model: string | null;
  provider: string | null;
  startedAt: number | null;
  /** Wall-clock duration; null until terminal. */
  durationMs: number | null;
  tokensUsed: number | null;
  /**
   * Structured token usage when available, plus the cost the platform priced
   * from it and the basis it used.
   *
   * `estimatedCostUsd` ABSENT means no cost was observed — never that the
   * trial was free. `costBasis.reason` says which: `no_pricing` (not an
   * MCPJam-billed model), `harness_mixed_models`, or `no_tokens`.
   *
   * `costBasis.source` distinguishes a figure MCPJam computed from its own
   * token counts (`gateway_pricing`) from one a customer's runner reported
   * (`sdk_runner`), which MCPJam neither computed nor verified. Gate totals
   * EXCLUDE the latter — see `gateInputFromPlatformRun`.
   *
   * Narrowed from `Record<string, unknown>` so a gate reading cost does not
   * have to re-guess the shape. Unknown keys still round-trip.
   */
  usage: PlatformEvalIterationUsage | null;
  actualToolCalls: Array<Record<string, unknown>>;
  expectedToolCalls: Array<Record<string, unknown>>;
  error: string | null;
  /**
   * PRESENT when MCPJam's own infrastructure failed this trial — the model
   * provider (`layer: "model"`), the sandbox, or the platform (an account or
   * admission limit). Such a trial is `status: "failed"`, measured nothing
   * about the server, is EXCLUDED from every pass rate and verdict, and its
   * eval fee is refunded. ABSENT on every other trial, including ones that
   * failed on the server or the agent.
   */
  infraError?: PlatformEvalInfraError;
  /**
   * Per-scorer verdicts for this iteration, in the evaluation contract's
   * shape. `null` when the run predates scoring, or when the stored payload
   * failed validation at the boundary — a public caller never receives
   * partially-trusted score data.
   */
  scores?: ScoreResult[] | null;
  /**
   * The definitions those scores were produced under, plus their hash.
   *
   * Ships with `scores` or not at all: `role` and the error policies live here,
   * so results without it cannot be told apart as gating or advisory.
   */
  evaluationConfig?: EvaluationConfigSnapshot | null;
  /** Set when the backend downgraded this iteration's verdict at ingest. */
  scoreIntegrity?: "score_integrity_invalid" | null;
  /** Verified D1 user-value chain rows, in chain order. */
  stageResults?: StageResultRow[];
  /** The first failed stage, when the verified derivation has one. */
  firstFailedStage?: UserValueStage;
  /** Coarse failure bucket; it may exist without a failed stage row. */
  failureCategory?: FailureCategory;
  /** Analyzer version that produced the stage rows. */
  stageAnalyzerVersion?: number;
  /** The server returned stage rows that failed D1 validation. */
  stageResultsUnverified?: true;
  /**
   * Observable patterns in this trial's tool calls — an identifier a result
   * surfaced that no later call carried, a repeat of the same search, a retry,
   * a pagination continuation.
   *
   * REPORT-ONLY. Nothing here decided this trial's `result`, and every pattern
   * has a benign reading: an unused identifier can mean the search already
   * answered the question, and a repeat can be a sensible refinement. Read
   * `identifierSignals.state` before reading the identifier kinds — a trial
   * whose results were not retained never looked for them.
   *
   * ABSENT means the trial PREDATES the measurement, or its producer could not
   * derive one. Never render an absent block as zero.
   */
  frictionSignals?: EvalTrialFrictionSignals;
  /** The server returned a friction document that failed validation. */
  frictionSignalsUnverified?: true;
  /**
   * Which server-controlled condition is SUSPECTED of contributing to one of
   * the patterns above, from an advisory per-trial judge.
   *
   * SUSPECTED, and the word is load-bearing: the judge saw one window of one
   * trial and named a plausible contributor. It is not evidence of cause —
   * only a controlled rewrite that changes the suspected response and holds
   * the rest comparable could be that — and nothing here entered this trial's
   * `result`, its chain, or its `failureCategory`.
   *
   * `status` is `scored`, `skipped` or `error`. ABSENT means no judge ran:
   * the trial predates it, nothing was flagged, or the deployment has it off.
   */
  suspectedConditionVerdict?: SuspectedConditionVerdict;
  /** The server returned a verdict that failed validation. */
  suspectedConditionUnverified?: true;
  /**
   * What this iteration actually ran on: the resolved model, rail and
   * connection, harness runtime, effective settings, every routing attempt and
   * any deviation from what was requested. Names a connection, never a key.
   *
   * ABSENT on iterations recorded before the record existed. Render that as
   * "not recorded", never reconstruct it from `model`/`provider`. Read it with
   * `readExecutionRecord` and print it with `formatExecutionProvenanceLine`.
   */
  execution?: ExecutionRecord;
  /**
   * Where this iteration stands with each judge, as the platform decides it.
   * ABSENT on servers that predate the field.
   */
  judges?: PlatformJudgeResults;
}

/**
 * One eval iteration's or goal run session's standing with each judge. The
 * run-level `PlatformEvalRunJudges` is the grading job's, not an iteration's.
 */
export interface PlatformJudgeResults {
  /** The goal judge's result: read `status` first; it says which fields exist. */
  goalCompletion: GoalJudgeResult;
}

/**
 * What an iteration's replay recording says about itself.
 *
 * `source` names the recorder, because the two differ in ways a reader can
 * see: `"widget"` is the local harness recording one Chromium context with
 * Playwright (a `.webm`, and it reports nothing else), `"hosted"` is an
 * unattended run on a hosted browser, recorded off the whole display to an
 * `.mp4` at a fixed rate.
 *
 * `distinctFrames` is the count AFTER identical frames were dropped, so a
 * static ten-minute run holds a handful against six hundred seconds. That is
 * the honest number; do not read it as a frame rate or as evidence of a fault.
 */
export interface PlatformEvalReplayVideoMeta {
  source: "hosted" | "widget";
  /** The rate the recorder was asked for, not the rate it wrote. */
  fps?: number;
  durationMs?: number;
  /** Frames actually written, after identical ones were dropped. */
  distinctFrames?: number;
  /**
   * The recording stopped at its size limit before the run ended.
   *
   * The file is a complete, playable PREFIX — not a corrupt file, and not the
   * whole run. Report it as such rather than as the run's full duration.
   */
  truncated?: boolean;
}

/** Public-safe evidence for one eval step (resolved URLs, no blob ids). */
export interface PlatformEvalStepEvidence {
  /** Widget→host tool calls the interaction triggered. */
  toolCalls?: Array<{
    name: string;
    args: unknown;
    ok: boolean;
    error?: string;
    /** Wall-clock ms for this widget→host call, when the harness recorded it. */
    elapsedMs?: number;
  }>;
  /** Resolved screenshot URL for the step's render/interaction. */
  screenshotUrl?: string;
  /** Resolved iteration replay video URL (same on every step of the run). */
  videoUrl?: string;
  /**
   * What that recording says about itself. Present only beside `videoUrl`.
   *
   * `truncated` is the field a caller cannot work out from the file: a run on
   * a hosted browser is recorded at a fixed rate and the recorder stops itself
   * at a size limit, so what lands is a complete, playable PREFIX of the run.
   * Seeking to a `videoOffsetMs` past that cut gets silence and no reason for
   * it unless this is read first.
   *
   * Every field but `source` is optional, and the local widget harness reports
   * none of them: it records with Playwright, which says nothing about the
   * file it wrote. Absent metadata means "not reported", never "zero".
   */
  videoMeta?: PlatformEvalReplayVideoMeta;
  /** Playback offset of this step within the replay video, when known. */
  videoOffsetMs?: number;
  /** "scripted" (authored) vs "computer_use" (model-driven) interaction. */
  source?: "computer_use" | "scripted";
  /** Human-readable interaction target (e.g. the button label). */
  locatorLabel?: string;
}

/**
 * One row per authored test step, in author order — the public mirror of the
 * fail-fast step engine. `status` is the per-step verdict; `evidence` is present
 * only when the step produced a screenshot / video / widget tool call.
 */
export interface PlatformEvalStepResult {
  stepId: string;
  stepIndex: number;
  kind: "prompt" | "toolCall" | "interact" | "assert";
  status: "ok" | "fail" | "skipped" | "pending";
  reason: string | null;
  evidence?: PlatformEvalStepEvidence;
}

/**
 * A page of step results, plus whether the evidence read behind them actually
 * completed.
 *
 * The route serves verdicts even when the trace blob cannot be loaded, so an
 * item with no `evidence` is ambiguous on its own: the step may have produced
 * none, or the blob loader may be down. `"unavailable"` says the second one
 * happened. Optional so a caller tolerates a backend that predates the marker.
 */
export type PlatformEvalStepsPage = PlatformPage<PlatformEvalStepResult> & {
  evidence?: "resolved" | "unavailable";
};

/**
 * Share link for a scenario. The URL embeds the access token; it is visible
 * to any caller who can read the scenario (same audience as the hosted UI).
 */
/** @deprecated Use {@link PlatformStudyLink}. Returned by the deprecated scenario reads. */
export interface PlatformScenarioLink {
  /** App-relative share path. */
  path: string;
  /** Absolute share URL. */
  url: string;
}

/**
 * A server attached to a scenario (HTTP servers only).
 *
 * @deprecated Use {@link PlatformStudyServer}.
 */
export interface PlatformScenarioServer {
  id: string;
  name: string;
  url: string | null;
  useOAuth: boolean;
}

// ── Studies ─────────────────────────────────────────────────────────────────
//
// The public shape of a published environment. Storage still calls the row a
// `scenario` and always will; these types are the projection the API serves.
//
// Declared as their own interfaces rather than aliases of the `PlatformScenario*`
// family they replace. Three of them genuinely differ — `PlatformStudyDetail`
// merges what were two reads, and the session/insight receipts spell `studyId`
// where the old ones spell `scenarioId` — and an alias for the rest would make
// this family half type-alias and half declaration for no reader's benefit.

/** A study's share link. */
export interface PlatformStudyLink {
  /** App-relative share path. */
  path: string;
  /** Absolute share URL. */
  url: string;
}

/** A server attached to a study (HTTP servers only). */
export interface PlatformStudyServer {
  id: string;
  name: string;
  url: string | null;
  useOAuth: boolean;
}

/** Summary of a published study, as returned by the list endpoint. */
export interface PlatformStudySummary {
  id: string;
  projectId: string | null;
  name: string;
  description: string | null;
  /** Who can use it: "project_members" | "invited_only" | "anyone_with_link". */
  mode: string | null;
  /** Chat surface style the study renders (e.g. "claude", "chatgpt"). */
  hostStyle: string | null;
  hostId: string | null;
  hostName: string | null;
  serverCount: number;
  serverNames: string[];
  link: PlatformStudyLink | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/**
 * One study's full read.
 *
 * The UNION of what used to be two operations: `get_scenario` served the
 * execution settings, `get_user_testing_scenario` served the environment id and
 * the insights envelope. Two generations of one read, and `get_study` is the
 * one that survives.
 *
 * The two widened fields are optional because they depend on the caller, not on
 * the study. A share-link guest may read a study's settings and may not read
 * either of them, so they are ABSENT rather than null for such a caller —
 * `null` would claim the study has no environment, which is never true.
 */
export interface PlatformStudyDetail extends PlatformStudySummary {
  /** Model the study chats with. */
  modelId: string | null;
  systemPrompt: string | null;
  temperature: number | null;
  requireToolApproval: boolean;
  servers: PlatformStudyServer[];
  /** The environment this study publishes. Absent when the caller may not see it. */
  environmentId?: string | null;
  /**
   * Findings aggregated over the latest analyzed window of real visitor
   * sessions. Absent when the caller may not have it, and on a server that
   * predates the envelope — the two degrade identically on purpose.
   */
  insights?: PlatformInsightsEnvelope;
}

/** Receipt for publishing an environment as a study. */
export interface PlatformStudy {
  id: string;
  environmentId: string;
  name: string;
  /**
   * Who may open the share link. `anyone_with_link` is the widest — anyone
   * holding the URL, signed in or not.
   */
  mode: "project_members" | "invited_only" | "anyone_with_link";
  /**
   * Bumped whenever access NARROWS (mode change, member removal, link
   * rotation). Sessions minted under an older version stop working, which is
   * what makes those changes take effect at once rather than at expiry.
   */
  accessVersion: number;
  /** The share link. Null when the study has no link token. */
  link: string | null;
  /** False when the environment was already published and this returned it. */
  created?: boolean;
  /**
   * True when `publish_study`'s create-time overrides (`name`, `description`,
   * `mode`) were NOT applied because the environment was already published.
   * Paired with `created: false`.
   */
  overridesIgnored?: boolean;
}

/** Receipt for unpublishing a study. */
export interface PlatformStudyDeleted {
  environmentId: string;
  /** False when the environment had no study — not an error. */
  deleted: boolean;
  id?: string;
}

/**
 * Study metadata after an update.
 *
 * NO `accessVersion`, deliberately: a mode change bumps it upstream, but the
 * envelope the route re-reads does not carry the new value, so the field was
 * null on every response while documenting itself as the revocation signal.
 * The publish response ({@link PlatformStudy}) carries the real one.
 */
export interface PlatformStudyUpdated {
  id: string;
  projectId: string;
  name: string | null;
  description: string | null;
  mode: string | null;
}

/** One visitor session on a study, as the list endpoint returns it. */
export interface PlatformStudySession {
  /** The address for the transcript route. */
  id: string;
  chatSessionId: string;
  messageCount: number;
  /** First message only. The transcript is a separate, explicit read. */
  preview: string;
  modelId?: string;
  toolCallCount?: number;
  /** The visitor abandoned mid-flow because a server demanded auth. */
  authInterrupted?: boolean;
  visitor: {
    displayName?: string;
    segment?: string;
    authType?: "signedIn" | "guest";
    recency?: "new" | "returning";
    deviceKind?: string;
    language?: string;
  };
  feedback: {
    rating: number | null;
    comment: string | null;
    count: number;
  };
  theme?: { id: string; label: string | null; keywords: string[] };
  startedAt: number;
  lastActivityAt: number;
}

/**
 * A study session's transcript, paged.
 *
 * The stored blob URL is never returned: it is a direct handle with no further
 * authorization, so handing it out would turn one authorized read into an
 * unbounded, unrevocable one.
 */
export interface PlatformStudySessionDetail {
  id: string;
  studyId: string;
  chatSessionId: string | null;
  modelId: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  /**
   * `null` — never 0 — when the transcript could not be read, which is why
   * this is nullable and the list DTO's is not. Zero would be a claim the
   * visitor said nothing, the opposite of what an unreadable blob means, and a
   * caller that only checked `messageCount` would act on it.
   */
  messageCount: number | null;
  /**
   * True when the stored conversation could not be read. Distinct from an
   * empty `messages`, which means the visitor genuinely said nothing.
   */
  transcriptUnavailable?: boolean;
  messages: PlatformTranscriptMessage[];
  nextCursor?: string;
}

/** Receipt for a study insights request. 202: scheduled, not done. */
export interface PlatformStudyInsightsRequested {
  studyId: string;
  projectId: string;
  windowId: string;
  status: "pending";
}

/**
 * Summary of a published scenario, as returned by the deprecated list endpoint.
 *
 * @deprecated Use {@link PlatformStudySummary}.
 */
export interface PlatformScenarioSummary {
  id: string;
  projectId: string | null;
  name: string;
  description: string | null;
  /** Who can use it: "project_members" | "invited_only" | "anyone_with_link". */
  mode: string | null;
  /** Chat surface style the scenario renders (e.g. "claude", "chatgpt"). */
  hostStyle: string | null;
  hostId: string | null;
  hostName: string | null;
  serverCount: number;
  serverNames: string[];
  link: PlatformScenarioLink | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/**
 * A scenario's full read-only settings: summary plus host execution config.
 *
 * @deprecated Use {@link PlatformStudyDetail}, which also carries the
 * environment id and the insights envelope this shape never had. NOT an alias
 * of it: the deprecated `/scenarios/{scenarioId}` route this describes still
 * returns exactly these fields and none of the widened ones, so aliasing would
 * be a compile-time claim about a runtime shape that is not made.
 */
export interface PlatformScenarioDetail extends PlatformScenarioSummary {
  /** Model the scenario chats with. */
  modelId: string | null;
  systemPrompt: string | null;
  temperature: number | null;
  requireToolApproval: boolean;
  servers: PlatformScenarioServer[];
}

/**
 * Response of `POST /projects/{p}/servers/{s}/doctor` — the hosted doctor
 * result, passed through verbatim by the API. Includes the probe outcome,
 * connection state, and full tools/resources/prompts listings with
 * per-collection checks, which is why `show_servers` needs only one call
 * per server.
 */
export type PlatformDoctorReport = ServerDoctorResult<unknown>;

/**
 * Response of `POST /projects/{p}/tunnels` — the relay grant the caller
 * hosts the tunnel WebSocket with, plus the registered server record's
 * identity. The `url` embeds the plaintext `?k=` bearer secret (also
 * persisted on the server record so evals/scenarios can target it); treat
 * the whole grant as a credential. Re-creating rotates the secret and
 * revokes the previous grant.
 */
export interface PlatformTunnelGrant {
  serverId: string;
  name: string;
  /** True when a server record with this name already existed. */
  existed: boolean;
  /** Previous URL, present when the existing record's URL was replaced. */
  previousUrl?: string;
  /** Previous transport, present when the record existed (e.g. "stdio"). */
  previousTransportType?: string;
  slug: string;
  /** Public tunnel URL with the `?k=` bearer secret. */
  url: string;
  /** Bearer for the relay edge WebSocket handshake. */
  connectToken: string;
  connectTokenExpiresAt?: number;
  relayWsUrl: string;
  secretVersion?: number;
}

/** Response of `POST /projects/{p}/tunnels/{serverId}/close`. */
export interface PlatformTunnelClosed {
  serverId: string;
  status: string;
}

// ── Journeys (the API surface for the Swarms product) ────────────────────────
//
// "Swarm" is deliberately not a resource noun. A swarm is a container users
// author in the UI; what EXECUTES is a journey (a persona pursuing a goal
// against one or more environments) and what it produces is a journey run.
//
// FLAG-GATED BETA (`sandboxes-enabled`). Reads are open — an empty list leaks
// nothing — but launching, cancelling and authoring are enforced server-side
// per organization, so an unflagged caller gets a structured
// FEATURE_UNAVAILABLE error from those.

// ── Goals ───────────────────────────────────────────────────────────────────
//
// The public shape of what a swarm executes. Storage still calls the row a
// `journey` and always will; these types are the projection the API serves.
//
// Three fields are spelled differently here than in the `PlatformJourney*`
// family they replace, and each is a rename the product already made: the
// owning id is `goalId`, the batch is `swarmRunId`, and the per-target
// execution count is `iterations` — what the UI's Iterations stepper has
// always written.

/** Lineage fields (`judgeNote`, `sources`, `possibleGap`) appear when set. */
export interface PlatformGoal extends PlatformGoalLineage {
  id: string;
  projectId: string;
  name: string;
  /** What the persona is trying to accomplish. Drives the whole run. */
  goal: string;
  personaId: string;
  /** The swarm container this goal was authored under, if any. Opaque. */
  swarmId: string | null;
  /** Environments this goal fans out across. Empty on a host-pinned goal. */
  environmentIds: string[];
  serverAttachmentId?: string;
  /** Sessions run against EACH target. Total sessions = targets x this. */
  iterations: number | null;
  maxTurns: number | null;
  setupWrites?: boolean;
  /** The goal-completion judge. Absent on older API deployments. */
  judge?: PlatformGoalJudge;
  createdAt: number;
  updatedAt: number;
}

export interface PlatformGoalRunTarget {
  hostId: string;
  hostName?: string;
  /** Execution identity. Two targets can share a `hostId`. */
  targetId?: string;
  modelId?: string;
}

export interface PlatformGoalRunAttempt {
  chatSessionId: string | null;
  hostId: string;
  targetId: string | null;
  sessionIndex: number;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PlatformGoalRun {
  verdictSummary?: JourneyRunVerdictSummary;
  report?: SwarmReport;
  id: string;
  projectId: string;
  goalId: string;
  /**
   * The batch this run was launched with. Sibling runs of one co-launched
   * wave share it; a solo relaunch is a wave of one.
   */
  swarmRunId?: string;
  status: "running" | "completed" | "partial" | "failed" | "rate_limited";
  /**
   * True when someone STOPPED this run. It reports `status: "failed"` because
   * the backend records cancellation as a marker rather than a status literal
   * — so check this before showing a run as a failure.
   */
  canceled: boolean;
  /** A durable Stop request exists, including while status is still running. */
  cancelRequested?: boolean;
  /** Background cancellation cleanup is pending. Absent means false. */
  cleanupPending?: boolean;
  /** True when the runner went silent and the watchdog settled the run. */
  stale: boolean;
  /** Raw marker behind `canceled` / `stale`, when present. */
  error?: string;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  };
  targets: PlatformGoalRunTarget[];
  persona?: {
    personaId: string | null;
    name: string | null;
    role: string | null;
  };
  /** Per-session execution records. Present on the single-run read. */
  attempts?: PlatformGoalRunAttempt[];
  targetSummaries?: Array<{
    hostId: string;
    targetId?: string;
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  }>;
  createdAt: number;
  lastHeartbeatAt?: number;
  /** The goal as this run launched it. Detail read only. */
  frozenGoal?: PlatformFrozenGoal;
  /** Common insights envelope (detail response only; lists stay compact).
   * Absent on servers deployed before the envelope existed. */
  insights?: PlatformInsightsEnvelope;
}

export interface PlatformGoalRunSession {
  criteria?: {
    status: "pending" | "completed" | "failed";
    generation: number;
    criterionIds?: string[];
    results?: {
      criterionId: string;
      passed: boolean;
      status?: "scored" | "error";
    }[];
  };
  verdict?: SwarmSessionVerdict;
  observations?: Array<{
    evaluatorId: string;
    predicateType: string;
    role: "advisory" | "required";
    status: "passed" | "failed" | "pending" | "unavailable";
  }>;
  /**
   * The session's document id — the same value `listChatSessions` returns as
   * `id`, so a session found here can be looked up there.
   */
  id: string;
  /**
   * The RUNTIME key for the same session, which the chat transport and the
   * app's deep links use. Distinct from `id` and not interchangeable with it.
   */
  chatSessionId: string;
  projectId: string;
  hostId?: string;
  runId?: string;
  goalId?: string;
  personaId?: string;
  personaLabel?: string;
  /**
   * ARCHIVAL state (`active` | `archived`) — a run session stays `active`
   * forever unless archived, so this says nothing about how it went. Read
   * `verdict` for goal grading and execution lifecycle. `outcome` is legacy execution only.
   */
  status: string | null;
  /**
   * How this session's run attempt ended: `succeeded` | `failed` |
   * `rate_limited` | `running` | `pending`, or null when the attempt cannot
   * be matched (historical runs). Absent on servers that predate the field.
   */
  outcome?: string | null;
  readiness: unknown;
  goalScore: PlatformSessionGoalScore | null;
  /** The session's grade from each judge. Absent on servers that predate it. */
  judges?: PlatformJudgeResults;
  messageCount: number;
  /**
   * Tool results the session stored, from every server and from the client's
   * own tools. Absent on rows that predate the counter, and on servers that
   * predate the field.
   */
  toolCallCount?: number;
  preview?: string;
  modelId?: string;
  startedAt: number | null;
  lastActivityAt: number | null;
}

/** How a launched run's conversations are funded. */
export interface PlatformSwarmFunding {
  sponsored: number;
  credits: number;
  total: number;
}

export interface PlatformGoalRunLaunched {
  /** The run id. Poll `getGoalRun` with it, or stop it with `cancel`. */
  id: string;
  goalId: string;
  projectId: string;
  /**
   * Always `"running"` — the run row exists and its fan-out has been started.
   * The response is a 202: nothing here says the goal has finished, only
   * that it is under way.
   */
  status: string;
  /**
   * True when an idempotency key replayed onto a run that ALREADY existed, so
   * nothing new was started. A retry of a dropped response lands here, which
   * is how you tell "I launched it" from "it was already going".
   */
  deduped: boolean;
  /**
   * How the run's conversations were funded: `sponsored` are paid from MCPJam's
   * per-user allowance, `credits` from the organization's. Absent when the
   * server does not report it.
   */
  funding?: PlatformSwarmFunding;
}

export interface PlatformGoalRunCanceled {
  id: string;
  /** Current status; may still be running while cancellation cleanup is pending. */
  status: PlatformGoalRun["status"];
  canceled: true;
  /** True when the run was ALREADY canceled and this call did nothing. */
  alreadyCanceled: boolean;
  /** Stop accepted; cleanup continues in the background. Absent means false on older servers. */
  cleanupPending?: boolean;
  /** Attempts this call moved to terminal. Zero on an idempotent replay. */
  finalized: number;
}

export interface PlatformGoalArchived {
  id: string;
  projectId: string;
  archived: true;
}

/** @deprecated Use {@link PlatformGoal}. */
export interface PlatformJourney {
  id: string;
  projectId: string;
  name: string;
  /** What the persona is trying to accomplish. Drives the whole run. */
  goal: string;
  personaId: string;
  /** The swarm container this journey was authored under, if any. Opaque. */
  swarmId: string | null;
  /** Environments this journey fans out across. Empty on a host-pinned journey. */
  environmentIds: string[];
  serverAttachmentId?: string;
  /** Sessions run against EACH target. Total sessions = targets x this. */
  sessionsPerTarget: number | null;
  maxTurns: number | null;
  setupWrites?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** @deprecated Use {@link PlatformGoalRunTarget}. */
export interface PlatformJourneyRunTarget {
  hostId: string;
  hostName?: string;
  /** Execution identity. Two targets can share a `hostId`. */
  targetId?: string;
  modelId?: string;
}

/** @deprecated Use {@link PlatformGoalRunAttempt}. */
export interface PlatformJourneyRunAttempt {
  chatSessionId: string | null;
  hostId: string;
  targetId: string | null;
  sessionIndex: number;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
}

/**
 * @deprecated Use {@link PlatformGoalRun}, which spells the owning id `goalId`
 * and the batch `swarmRunId`. NOT an alias: this shape is what the deprecated
 * `/journey-runs` routes still send.
 */
export interface PlatformJourneyRun {
  verdictSummary?: JourneyRunVerdictSummary;
  report?: SwarmReport;
  id: string;
  projectId: string;
  journeyId: string;
  /**
   * The batch this run was launched with. Sibling runs of one co-launched
   * wave share it; a solo relaunch is a wave of one.
   */
  waveId?: string;
  status: "running" | "completed" | "partial" | "failed" | "rate_limited";
  /**
   * True when someone STOPPED this run. It reports `status: "failed"` because
   * the backend records cancellation as a marker rather than a status literal
   * — so check this before showing a run as a failure.
   */
  canceled: boolean;
  /** A durable Stop request exists, including while status is still running. */
  cancelRequested?: boolean;
  /** Background cancellation cleanup is pending. Absent means false. */
  cleanupPending?: boolean;
  /** True when the runner went silent and the watchdog settled the run. */
  stale: boolean;
  /** Raw marker behind `canceled` / `stale`, when present. */
  error?: string;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  };
  targets: PlatformJourneyRunTarget[];
  persona?: {
    personaId: string | null;
    name: string | null;
    role: string | null;
  };
  /** Per-session execution records. Present on the single-run read. */
  attempts?: PlatformJourneyRunAttempt[];
  targetSummaries?: Array<{
    hostId: string;
    targetId?: string;
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  }>;
  createdAt: number;
  lastHeartbeatAt?: number;
  /** Common insights envelope (detail response only; lists stay compact).
   * Absent on servers deployed before the envelope existed. */
  insights?: PlatformInsightsEnvelope;
}

/** @deprecated Use {@link PlatformGoalRunSession}. */
export interface PlatformJourneyRunSession {
  criteria?: {
    status: "pending" | "completed" | "failed";
    generation: number;
    criterionIds?: string[];
    results?: {
      criterionId: string;
      passed: boolean;
      status?: "scored" | "error";
    }[];
  };
  verdict?: SwarmSessionVerdict;
  observations?: Array<{
    evaluatorId: string;
    predicateType: string;
    role: "advisory" | "required";
    status: "passed" | "failed" | "pending" | "unavailable";
  }>;
  /**
   * The session's document id — the same value `listChatSessions` returns as
   * `id`, so a session found here can be looked up there.
   */
  id: string;
  /**
   * The RUNTIME key for the same session, which the chat transport and the
   * app's deep links use. Distinct from `id` and not interchangeable with it.
   */
  chatSessionId: string;
  projectId: string;
  hostId?: string;
  runId?: string;
  journeyId?: string;
  personaId?: string;
  personaLabel?: string;
  /**
   * ARCHIVAL state (`active` | `archived`) — a run session stays `active`
   * forever unless archived, so this says nothing about how it went. Read
   * `verdict` for goal grading and execution lifecycle. `outcome` is legacy execution only.
   */
  status: string | null;
  /**
   * How this session's run attempt ended: `succeeded` | `failed` |
   * `rate_limited` | `running` | `pending`, or null when the attempt cannot
   * be matched (historical runs). Absent on servers that predate the field.
   */
  outcome?: string | null;
  readiness: unknown;
  goalScore: PlatformSessionGoalScore | null;
  /** The session's grade from each judge. Absent on servers that predate it. */
  judges?: PlatformJudgeResults;
  messageCount: number;
  /**
   * Tool results the session stored, from every server and from the client's
   * own tools. Absent on rows that predate the counter, and on servers that
   * predate the field.
   */
  toolCallCount?: number;
  preview?: string;
  modelId?: string;
  startedAt: number | null;
  lastActivityAt: number | null;
}

// ── Scenarios (the API surface for user testing) ─────────────────────────────
//
// A scenario is a project environment published for people outside the project
// to talk to. It is a `scenarios` row all the way down: this used to be a
// transport-DTO rename over a `chatboxes` table, and that split is gone —
// storage, routes and operations all say scenario now.
//
// `PlatformScenario` here is the PUBLISH response. The list/read shapes are
// `PlatformScenarioSummary` and `PlatformScenarioDetail` above; they were
// named for the old table, and kept the `Summary` suffix rather than colliding
// with this one.

/** @deprecated Use {@link PlatformStudy}. */
export interface PlatformScenario {
  id: string;
  environmentId: string;
  name: string;
  /**
   * Who may open the share link. `anyone_with_link` is the widest — anyone
   * holding the URL, signed in or not.
   */
  mode: "project_members" | "invited_only" | "anyone_with_link";
  /**
   * Bumped whenever access NARROWS (mode change, member removal, link
   * rotation). Sessions minted under an older version stop working, which is
   * what makes those changes take effect at once rather than at expiry.
   */
  accessVersion: number;
  /** The share link. Null when the scenario has no link token. */
  link: string | null;
  /** False when the environment was already published and this returned it. */
  created?: boolean;
  /**
   * True when `publishScenario`'s create-time overrides (`name`,
   * `description`, `mode`) were NOT applied because the environment was
   * already published. Paired with `created: false`.
   *
   * Declared here rather than as an intersection at the two call sites that
   * return it. Both did — `Promise<PlatformScenario & { overridesIgnored?:
   * boolean }>` — which typed the field for a caller who read it off the
   * return value and left it invisible to anything holding a
   * `PlatformScenario`, including the spec↔types parity check. A field the
   * wire really carries belongs on the interface that describes the wire.
   */
  overridesIgnored?: boolean;
}

/** @deprecated Use {@link PlatformStudyDeleted}. */
export interface PlatformScenarioDeleted {
  environmentId: string;
  /** False when the environment had no scenario — not an error. */
  deleted: boolean;
  id?: string;
}

/** Result of `POST /projects/{p}/journeys/{journeyId}/runs`. */
/** @deprecated Use {@link PlatformGoalRunLaunched}. */
export interface PlatformJourneyRunLaunched {
  /** The run id. Poll `getJourneyRun` with it, or stop it with `cancel`. */
  id: string;
  journeyId: string;
  projectId: string;
  /**
   * Always `"running"` — the run row exists and its fan-out has been started.
   * The response is a 202: nothing here says the journey has finished, only
   * that it is under way.
   */
  status: string;
  /**
   * True when an idempotency key replayed onto a run that ALREADY existed, so
   * nothing new was started. A retry of a dropped response lands here, which
   * is how you tell "I launched it" from "it was already going".
   */
  deduped: boolean;
  /** See {@link PlatformGoalRunLaunched.funding}. */
  funding?: PlatformSwarmFunding;
}

/** Result of `POST /projects/{p}/journey-runs/{runId}/cancel`. */
/** @deprecated Use {@link PlatformGoalRunCanceled}. */
export interface PlatformJourneyRunCanceled {
  id: string;
  /** Current status; may still be running while cancellation cleanup is pending. */
  status: PlatformJourneyRun["status"];
  canceled: true;
  /** True when the run was ALREADY canceled and this call did nothing. */
  alreadyCanceled: boolean;
  /** Stop accepted; cleanup continues in the background. Absent means false on older servers. */
  cleanupPending?: boolean;
  /** Attempts this call moved to terminal. Zero on an idempotent replay. */
  finalized: number;
}

// ── Swarms authoring + insights ─────────────────────────────────────────────

/** A reusable synthetic character. The GOAL lives on the journey, not here. */
export interface PlatformPersona {
  /** Durable id — what journeys reference and every route here addresses. */
  id: string;
  projectId: string;
  /**
   * Stable slug key, shared with exported session data. Useful for correlating
   * transcripts; NOT an address for this API.
   */
  slug: string;
  name: string;
  role: string;
  notes: string | null;
  /** manual | generated | cluster — how the persona came to exist. */
  source: string;
  seedKeywords?: string[];
  avatar: { shape: number | null; palette: number | null };
  createdAt: number;
  updatedAt: number;
}

/**
 * A PROJECT SECRET — metadata only, always.
 *
 * There is no `value` field on this type, and there is no route, operation, or
 * tool that returns one. A secret is written and delivered; it is never read
 * back. That is the contract, not a default: the only code that decrypts writes
 * into a sandbox's environment or an egress policy and returns nothing.
 */
export interface PlatformSecret {
  id: string;
  projectId: string;
  /**
   * The environment-variable name (`^[A-Z_][A-Z0-9_]*$`). This IS the secret's
   * identity: it is what a materialized delivery exports, what a workflow
   * references, and what stays stable across a rotation. Immutable — renaming
   * is delete-and-recreate.
   */
  name: string;
  description: string | null;
  /**
   * How the value reaches a run.
   *
   *  - `"brokered"` — injected as a request header by the sandbox's egress
   *    proxy, OUTSIDE the VM. The box never holds it, so a prompt-injected
   *    agent has nothing to exfiltrate. Prevents EXTRACTION, not USE: any
   *    process in the box can call the bound host while the policy is live.
   *    HTTPS APIs only (the proxy binds domain rules on ports 80/443).
   *  - `"materialized"` — a real environment variable inside the box, because a
   *    CLI cannot read a header the proxy adds. EXTRACTABLE BY DESIGN: `env`
   *    prints it.
   */
  delivery: "brokered" | "materialized";
  /** Brokered only: the exact hostnames the header is injected on. */
  brokerHosts?: string[];
  /** Brokered only: the header name, e.g. `Authorization`. */
  brokerHeader?: string;
  /** Brokered only: the header value template; `{}` is where the value goes. */
  brokerTemplate?: string;
  /**
   * `"project"` — admin-managed, delivered to every member's sessions.
   * `"user"` — personal; delivered ONLY in sessions its owner starts, and
   * silently absent from another member's run of the same environment.
   * Immutable — re-sharing is delete-and-recreate.
   */
  sharing: "user" | "project";
  /** Personal secrets only. Project-shared rows have no owner. */
  ownerUserId?: string;
  /**
   * When this secret was last HANDED TO a run — not when it was last used.
   * Brokered use is unobservable by construction (the proxy injects the header;
   * we never see the request), so "used" would be a number nobody can honestly
   * produce. `null` means nothing has been recorded, which is not the same as
   * "never delivered".
   */
  lastDeliveredAt: number | null;
  createdAt: number;
  updatedAt: number;
  createdByUserId: string;
  updatedByUserId: string;
}

/**
 * Result of deleting a secret. A HARD delete — the row and the ciphertext both
 * go. This is the revoke button, so it must not be soft.
 */
export interface PlatformSecretDeleted {
  id: string;
  projectId: string;
  /** Echoed so a caller logging the revoke does not need a prior read. */
  name: string;
  deleted: true;
}

/**
 * A TRACE DESTINATION — where an organization's traces are STREAMED.
 *
 * There is no `headers` field on this type, and there is no route, operation,
 * or tool that returns one. Header values are written and used; they are never
 * read back. That is the contract, not a default: the only code that decrypts
 * them builds an outbound OTLP request and returns nothing to a caller.
 */
/**
 * An organization's ceiling on MCPJam-billed spend for the current billing
 * window.
 *
 * Dollars on the wire, credits in the store, and BOTH are reported so a
 * caller never has to know the conversion (1 credit = 1¢) to check its own
 * arithmetic against the ledger's.
 *
 * This governs MCPJam-billed spend only. Work run on your own provider keys
 * is recorded but never counted against the cap, because MCPJam did not
 * charge you for it.
 */
export interface PlatformSpendBudget {
  /** The ceiling in USD. `null` means uncapped — the default. */
  capUsd: number | null;
  /** The same ceiling in credits, as stored. `null` when uncapped. */
  capCredits: number | null;
  /**
   * Whole percents of the cap that raise an alert. Reaching the cap always
   * alerts, so 100 never appears here.
   */
  alertPercents: number[];
  /** Spend so far in this window. Present and meaningful even when uncapped. */
  spentUsd: number;
  spentCredits: number;
  /**
   * The window is the organization's BILLING ANCHOR period, not the calendar
   * month: a budget that reset on the 1st while credits reset on the 14th
   * would be a ceiling on the wrong thing.
   */
  windowStartAt: number;
  windowEndsAt: number;
  /** Thresholds already alerted in this window; each fires at most once. */
  alertedPercents: number[];
  /** When the cap was reached, if it has been. `null` otherwise. */
  capReachedAt: number | null;
  updatedAt: number | null;
  /** The accepted range for `capUsd`, so a client can validate before sending. */
  minCapUsd: number;
  maxCapUsd: number;
  /** False for a personal organization, which cannot carry a budget. */
  supported: boolean;
}

export interface PlatformTraceDestination {
  id: string;
  organizationId: string;
  name: string;
  /** False stops streaming without discarding the configuration. */
  enabled: boolean;
  /** Normalized server-side: HTTPS, and ending in `/v1/traces`. */
  endpointUrl: string;
  /** The header NAMES this destination sends. Never their values. */
  headerNames: string[];
  /** Extra resource attributes merged into every export. `mcpjam.*` is reserved. */
  resourceAttributes: Record<string, string>;
  /**
   * Which traces this destination subscribes to. `direct` is Playground, and
   * only sessions SHARED to the workspace are ever sent — a private Playground
   * session is excluded server-side and cannot be opted in. `event` selects
   * background trigger runs; until they export under their own source type (a
   * server-side rollout), they still match `direct`, as a Playground event
   * turn always does.
   */
  sourceTypes: Array<
    "eval" | "scenario" | "study" | "swarm" | "direct" | "event"
  >;
  /**
   * False (the default) redacts prompts, outputs, tool arguments and
   * screenshots. The message envelopes still ship, so a vendor's GenAI views
   * still list the spans — with `__REDACTED__` where the content would be.
   */
  includeContent: boolean;
  compression: "gzip" | "none";
  /** `null` means every project in the organization, present and future. */
  projectIds: string[] | null;
  /** The vendor preset this was created from, if any. UI sugar; not behaviour. */
  preset: string | null;
  /**
   * Non-null means NOTHING IS BEING QUEUED. `reason` is a machine name so a
   * client can map it to its own copy: `manual`, `auth_failed`,
   * `secret_unreadable`, `too_many_failures`, `endpoint_private`,
   * `redirect_required`.
   */
  paused: { at: number; reason: string } | null;
  health: PlatformTraceDestinationHealth | null;
  lastTest: { at: number; status: string; error: string | null } | null;
  createdAt: number;
  updatedAt: number;
}

/** Delivery health for one destination. `null` until the first attempt. */
export interface PlatformTraceDestinationHealth {
  lastAttemptAt: number | null;
  lastDeliveryAt: number | null;
  lastDeliveryStatus: string | null;
  /** The vendor's own error text, truncated. */
  lastDeliveryError: string | null;
  lastHttpStatus: number | null;
  /**
   * PERMANENT failures in a row. Retryable ones (429, 5xx, network) climb a
   * separate backoff instead — a vendor outage must not trip the breaker and
   * turn the export off.
   */
  consecutiveFailures: number;
  /** While in the future, deliveries to this destination are held. */
  retryNotBefore: number | null;
  /**
   * Sessions with work still owed. A BOUNDED PROBE, not a count: see
   * `pendingCountCapped`.
   */
  pendingCount: number;
  /** True when `pendingCount` hit the probe ceiling — read it as "N or more". */
  pendingCountCapped: boolean;
  deliveredSessionCount: number;
  deliveredSpanCount: number;
  /** Units given up on after exhausting retries, or refused permanently. */
  deadLetterCount: number;
}

/**
 * A destination just resumed. `pausedSince` is the instant the pause began, so
 * a caller can size the gap — NOTHING was queued while it was paused, and the
 * only way to fill the window is a backfill.
 */
export interface PlatformTraceDestinationResumed
  extends PlatformTraceDestination {
  pausedSince: number | null;
}

/**
 * A test span was SCHEDULED. Not "delivered": the send is a network round trip
 * to a third party, and its outcome lands on the destination's `lastTest`.
 */
export interface PlatformTraceDestinationTestScheduled {
  id: string;
  scheduled: true;
}

/**
 * Result of deleting a trace destination. Streaming stops and anything queued
 * is discarded. Traces ALREADY DELIVERED stay in the vendor's system — MCPJam
 * cannot retract them.
 */
export interface PlatformTraceDestinationDeleted {
  id: string;
  deleted: true;
}

/** One replay of a window of history into a destination. */
export interface PlatformTraceDestinationBackfillJob {
  id: string;
  destinationId: string;
  organizationId: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  /** The instant the window starts. Sessions active since then are queued. */
  since: number;
  sessionsScanned: number;
  sessionsQueued: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

/** Result of deleting a persona. The delete is SOFT: history still resolves it. */
export interface PlatformPersonaDeleted {
  id: string;
  projectId: string;
  deleted: true;
}

/** Result of archiving a journey. Its runs and transcripts stay readable. */
/** @deprecated Use {@link PlatformGoalArchived}. */
export interface PlatformJourneyArchived {
  id: string;
  projectId: string;
  archived: true;
}

/** A swarm CONTAINER: shared execution config for the goals authored in it. */
export interface PlatformSwarm {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  /** Default fan-out for goals authored under this container. */
  environmentIds: string[];
  /** Sessions run against EACH target. Total sessions = targets x this. */
  iterations: number | null;
  /**
   * @deprecated Use {@link PlatformSwarm.iterations}. Emitted alongside it
   * until GA because `create_swarm`/`update_swarm` kept their names through
   * the goal rename and so have no renamed twin to carry the new spelling.
   */
  sessionsPerTarget: number | null;
  maxTurns: number | null;
  setupWrites?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PlatformSwarmArchived {
  id: string;
  projectId: string;
  archived: true;
}

/** One rubric criterion's tally over a run. The four counts are NOT mergeable. */
export interface PlatformScorecardCriterion {
  id: string;
  label: string | null;
  kind: string;
  passCount: number;
  failCount: number;
  /** Claimed for grading and unfinished — includes crashed runners. */
  pendingCount: number;
  /**
   * Sessions whose GRADING broke. Distinct from `failCount` on purpose:
   * folding them together makes a crashed judge look like a regression.
   */
  failedGradingCount: number;
}

/** Deterministic rubric result for one run. No model involved. */
export interface PlatformRunScorecard {
  runId: string;
  /**
   * Every criterion the run's rubric declared, in snapshot order — including
   * ones nothing was graded against. An absent row would be indistinguishable
   * from a criterion that was never configured.
   */
  criteria: PlatformScorecardCriterion[];
  sessionsTotal: number;
  sessionsGraded: number;
}

export interface PlatformSwarmOverviewFinding {
  criterionId: string;
  label: string | null;
  kind: string | null;
  failCount: number;
  pendingCount: number;
  failedGradingCount: number;
  /**
   * The DENOMINATOR for any rate you compute. Never divide by the session
   * total — 3 failures of 4 graded sessions out of 40 attempted is not 7.5%.
   */
  sessionsGraded: number;
  /** Consecutive runs of this journey where the criterion failed. */
  runStreak: number;
}

export interface PlatformSwarmOverviewRun {
  runId: string;
  /**
   * The goal this run executed, and its name and archived state.
   *
   * `get_swarms_overview` kept its name through the goal rename, so this shape
   * has no renamed twin to carry the new spellings. It emits both until GA.
   */
  goalId: string;
  goalName: string;
  goalArchived: boolean;
  /** @deprecated Use {@link PlatformSwarmOverviewRun.goalId}. */
  journeyId: string;
  /** @deprecated Use {@link PlatformSwarmOverviewRun.goalName}. */
  journeyName: string;
  /** @deprecated Use {@link PlatformSwarmOverviewRun.goalArchived}. */
  journeyArchived: boolean;
  personaName: string;
  status: string;
  /** The batch this run was launched with. */
  swarmRunId?: string;
  /** @deprecated Use {@link PlatformSwarmOverviewRun.swarmRunId}. */
  waveId?: string;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  };
  goalCompletion: {
    gradedCount: number;
    passedCount: number;
    avgScore: number | null;
    pendingCount: number | null;
    failedCount: number | null;
  } | null;
  findings: PlatformSwarmOverviewFinding[];
  targets: Array<{
    hostName: string;
    modelId: string;
    environmentName?: string;
  }>;
  createdAt: number;
}

/** Project-wide roll-up across recent runs. */
export interface PlatformSwarmOverview {
  runs: PlatformSwarmOverviewRun[];
  /**
   * The same runs grouped by swarm run, each with its state. Absent from
   * servers that predate the grouping.
   */
  swarmRuns?: PlatformSwarmOverviewSwarmRun[];
  runsConsidered: number;
  goalCompletion: {
    gradedCount: number;
    passedCount: number;
    /** `null` when nothing is graded yet — never 0, which would read as "all failed". */
    passRate: number | null;
    runsWithGrades: number;
    trend: Array<{
      dayStartMs: number;
      gradedCount: number;
      passedCount: number;
      passRate: number;
    }>;
  };
}

/** A criterion that keeps failing, tracked across waves. */
export interface PlatformSwarmFinding {
  id: string;
  /** Stable identity across waves — what makes a streak a streak. */
  fingerprint: string;
  dimension: string;
  subject: { kind: string; id: string; label: string };
  /** new | recurring | regressed | resolved. */
  status: string;
  occurrenceCount: number;
  lastSeenWaveId: string;
  firstSeenAt: number;
  lastSeenAt: number;
  resolvedAt: number | null;
  dismissedAt: number | null;
  updatedAt: number;
}

export interface PlatformFindingDismissed {
  id: string;
  projectId: string;
  dismissed: boolean;
}

/**
 * The common actionable-insights envelope — one shape across Eval runs,
 * Swarm waves, and User Testing windows. Hand-mirrored from the backend's
 * `lib/insightsEnvelope.ts` (two-repo type discipline).
 *
 * Reading rules for consumers (including agents):
 * - Findings are AGGREGATED per run/wave/window; `evidence` points at
 *   exemplar sessions or iterations, not one finding per session.
 * - Only `actionTarget: "mcp_server"` with `actionability: "ready"`
 *   authorizes proposing a change to the MCP server. Every other action
 *   target names different work (agent config, eval case, environment,
 *   investigation) and must NOT be "fixed" in server code.
 * - `findings` is empty unless `status === "completed"`. An empty completed
 *   list is a real "nothing to act on" answer.
 * - Reads never trigger generation; `status` is observational.
 */
export type PlatformInsightsStatus =
  | "not_available"
  | "not_requested"
  | "pending"
  | "completed"
  | "failed";

export type PlatformInsightScope =
  | { kind: "eval_run"; id: string }
  | { kind: "swarm_wave"; id: string; runId: string }
  | {
      kind: "user_testing_window";
      id: string;
      scenarioId: string;
      windowStartAt: number;
      windowEndAt: number;
    };

export type PlatformInsightAttribution =
  | "unknown"
  | "server_contract"
  | "server_runtime"
  | "server_capability"
  | "agent_or_prompt"
  | "test_design"
  | "environment";

export type PlatformInsightActionTarget =
  | "investigate"
  | "mcp_server"
  | "agent_configuration"
  | "eval_case"
  | "environment";

export type PlatformInsightActionability =
  | "informational"
  | "investigate"
  | "ready";

export interface PlatformActionableFindingEvidence {
  sessionId?: string;
  iterationId?: string;
  kind: "tool_error" | "transcript" | "feedback" | "judge" | "contrast";
  /** Scrubbed and clipped at the producer. */
  excerpt: string;
  toolName?: string;
  errorCode?: string;
}

export interface PlatformActionableFinding {
  /** Stable remediation id (`rf_<16 hex>`) — survives dynamic error values. */
  id: string;
  /** The registry signal this derives from; several findings may share one. */
  signalFingerprint: string;
  title: string;
  category:
    | "unknown"
    | "tool_contract"
    | "tool_runtime"
    | "capability_gap"
    | "workflow"
    | "agent_behavior"
    | "test_design"
    | "environment";
  attribution: PlatformInsightAttribution;
  actionTarget: PlatformInsightActionTarget;
  actionability: PlatformInsightActionability;
  severity: "info" | "low" | "medium" | "high";
  confidence: "low" | "medium" | "high";
  /** Deterministic observation — counts and identities, never model prose. */
  observed: string;
  rootCause?: string;
  recommendation: string;
  acceptanceCriteria: string[];
  affected: {
    count: number;
    total: number;
    unit: "iterations" | "sessions";
  };
  patternSlug?: string;
  /** Present only when a server (and, for tool surfaces, tool) resolved
   * against the pinned snapshot. Required for `mcp_server`/`ready`. */
  target?: {
    serverId: string;
    toolName?: string;
    surface:
      | "description"
      | "input_schema"
      | "output_schema"
      | "handler"
      | "server_instructions"
      | "capability";
    fieldPath?: string;
    snapshotHash: string;
    currentDefinition?: {
      description?: string;
      inputSchemaJson?: string;
      outputSchemaJson?: string;
      truncated: boolean;
    };
  };
  evidence: PlatformActionableFindingEvidence[];
}

/**
 * How much of the population an OBSERVATION describes.
 *
 * Additive and separate from `status`, which describes a model GENERATION.
 * A deployment that predates findings omits it, and a consumer must read
 * absence as "this server does not report observations", never as
 * `unavailable`.
 */
export type PlatformInsightsObservationState =
  | "ready"
  | "partial"
  | "unavailable";

/** Coverage for `currentFindings`, describing its OWN population. */
export interface PlatformInsightsObservationCoverage {
  unit: "iterations";
  analyzed: number;
  total: number;
  gradedCount: number;
  /** Counted reasons an iteration was left out. Open map: a new exclusion
   * class must not require a consumer change to keep validating. */
  exclusions: Record<string, number>;
}

/** Where a finding's observation came from, and how complete it is. */
export interface PlatformInsightsFindingProvenance {
  recurrence?: {
    claimId: string;
    occurrences: number;
    analyzedRuns: number;
    firstSeenAt: number;
    firstSourceId: string;
    previousSourceId?: string;
    novelty: "measured" | "notMeasured";
  };
  candidateId: string;
  stage?: import("../contract/chain.js").UserValueStage;
  reason?: import("../contract/stage-derivation.js").StageReason;
  groupKind: string;
  basis: "measured" | "judged" | "mixed" | "unknown";
  /**
   * How the CATEGORY was decided: `schema` proved it against the tool's
   * pinned input schema, `error_code` read a standardized JSON-RPC/HTTP code,
   * `error_text` matched keywords in prose a server author wrote freely,
   * `none` did not decide.
   */
  classificationBasis?: "schema" | "error_code" | "error_text" | "none";
  /** `sampled` ⇒ tool identity came from inspected exemplars only, so no
   * run-wide mechanism rate is claimed. */
  mechanismBasis: "complete" | "sampled" | "none";
  affectedIterationIds: string[];
  /** For a mechanism consolidated across error groups: the deterministic
   * candidates it was merged from. */
  sourceCandidateIds?: string[];
  /**
   * Per-member verification of an AI mechanism. Every trial the mechanism
   * proposed was checked against its own recorded evidence; `confirmed` is
   * the published count, and the others are disclosed, never counted.
   * Absent on deterministic groups and on older backends.
   */
  verification?: {
    proposed: number;
    confirmed: number;
    unsupported: number;
    inconclusive: number;
    unchecked: number;
    members?: Array<{
      iterationId: string;
      verdict: "supported" | "unsupported" | "inconclusive" | "unchecked";
      reason?: string;
    }>;
  };
  /** Per-prose-field origin for the view this provenance accompanies.
   * Producer-owned: a deterministic fallback sentence and a model that wrote
   * the same sentence are indistinguishable to a consumer. */
  proseOrigin?: {
    observed: "deterministic" | "ai" | "unknown";
    title: "deterministic" | "ai" | "unknown";
    rootCause: "deterministic" | "ai" | "unknown";
    recommendation: "deterministic" | "ai" | "unknown";
    acceptanceCriteria: "deterministic" | "ai" | "unknown";
  };
  judgeCoverage?: {
    evaluatorId: string;
    evaluatorLabel: string;
    graded: number;
    eligible: number;
    nonGraded: { pending: number; skipped: number; errored: number };
  };
  populationCaveat?: string;
}

/**
 * Why one iteration has no model-written report.
 *
 * Closed so a reader gets an instruction rather than a code: "Trace too large
 * to analyze" and "the daily analysis budget is spent" are different next
 * steps. The producer narrows an unknown value to `analysis_unavailable`, so a
 * newer server can add a reason without breaking an older client's label table.
 */
export type PlatformEvalIterationReportUnavailableReason =
  | "trace_too_large"
  | "context_too_large"
  | "budget"
  | "missing_trace"
  | "extraction_rejected"
  | "analysis_unavailable";

/**
 * One iteration's trace report, as the run page's iteration drawer reads it.
 *
 * `pending` is the state a reader meets most often on a large run: the read
 * phase is still working through the population and THIS iteration's row has
 * not been written yet. It is distinct from the absent report (`null` from the
 * query) that means nobody ever analyzed the run.
 *
 * Pinned against the producer by `tests/fixtures/eval-iteration-report/wire.json`
 * in mcpjam-backend, mirrored here — these declarations are hand-mirrored and
 * nothing else notices them drifting.
 */
export interface PlatformEvalIterationReport {
  schemaVersion: 1;
  iterationId: string;
  runRevision: string;
  builtAt: number;
  modelUsed?: string;
  status: "ready" | "stale" | "failed" | "pending";
  reason?: PlatformEvalIterationReportUnavailableReason;
  /** Present on `pending` only: iterations read so far, of the population. */
  progress?: { done: number; total: number };
  rows: Array<{
    joinKey: string;
    stage: import("../contract/chain.js").UserValueStage;
    verdictSeen: string;
    actual: string;
    citations: string[];
  }>;
  stageNotes?: Array<{
    stage: import("../contract/chain.js").UserValueStage;
    actual: string;
    citations: string[];
  }>;
}

/** The trace analysis pipeline's progress, while one exists for the run. */
export interface PlatformEvalFindingsAnalysis {
  phase: "reading" | "grouping" | "checking" | "done" | "failed";
  progress: { done: number; total: number; unit: "iterations" };
  models: string[];
  completeness: {
    iterationReports: number;
    embedded?: number;
    unindexed?: number;
    total: number;
    missingTraces: number;
  };
}

/**
 * An eval run's findings. Shaped so a consumer can tell an older server
 * (field absent on the envelope) from a run with no snapshot yet
 * (`snapshot: null`).
 */
export interface PlatformUnifiedFindings {
  capability: "unified_findings_v1";
  analysis?: PlatformEvalFindingsAnalysis;
  snapshot: {
    builtAt: number;
    sourceRevision: string;
    minerVersion: number;
    omittedGroups: number;
    /** The zero-AI view, kept reachable after a model succeeds. */
    deterministicFindings: PlatformActionableFinding[];
    provenance: PlatformInsightsFindingProvenance[];
    trim?: { droppedEvidence: number; droppedCandidates: number };
    enrichment: null | {
      status: "ready" | "stale";
      generatedAt: number;
      modelUsed: string;
      /** What the pipeline inspected; counts describe inspected evidence. */
      discovery: {
        reviewedIterations: number;
        totalIterations: number;
        reviewedFailedIterations: number;
        totalFailedIterations: number;
        missingTraces: number;
        truncatedTraces: number;
        omittedEvidence: number;
      };
    };
  } | null;
  job: null | {
    kind: "build" | "enrich";
    status: PlatformFindingsJobStatus;
    startedAt: number;
    updatedAt: number;
    errorCode?: string;
    errorMessage?: string;
  };
  canBuild: boolean;
  canEnrich: boolean;
  /**
   * One problem per recorded observation, joined by the backend. Absent from
   * older backends. Check `version` before rendering; render it alone.
   */
  findingsView?: PlatformEvalFindingsView;
}

export interface PlatformInsightsEnvelope {
  journeyFindings?: PlatformSwarmJourneyFindings | null;
  journeyFindingsJob?: PlatformSwarmJourneyFindingsJob | null;
  schemaVersion: 1;
  scope: PlatformInsightScope;
  status: PlatformInsightsStatus;
  reasonCode: string | null;
  retryable: boolean;
  error: { code: string; message: string } | null;
  generatedAt: number | null;
  updatedAt: number | null;
  summary: string | null;
  coverage: {
    unit: "iterations" | "sessions";
    analyzed: number;
    total: number;
    gradedCount?: number;
    feedbackCount?: number;
    truncated: boolean;
    lowConfidence: boolean;
  };
  findings: PlatformActionableFinding[];
  /**
   * The always-available observation view, populated independently of
   * `status`. Optional: absent on a server that predates it. An explicit `[]`
   * is a real "nothing here needs a change" and must NOT fall back to
   * `findings`.
   */
  currentFindings?: PlatformActionableFinding[];
  observationState?: PlatformInsightsObservationState;
  observationCoverage?: PlatformInsightsObservationCoverage;
  /** The run's findings; absent on a server that predates them. */
  unifiedFindings?: PlatformUnifiedFindings;
  /** Swarm only. Launch outcomes never appear as findings. */
  runHealth?: {
    targets: Array<{
      subjectKind: "environment" | "host";
      subjectId: string;
      subjectLabel: string;
      attempted: number;
      succeeded: number;
      failed: number;
      rateLimited: number;
    }>;
  };
  truncation: {
    truncated: boolean;
    omittedFindings: number;
    omittedEvidence: number;
    contractTruncated: boolean;
  };
}

/**
 * A repository whose pull requests run an eval suite.
 *
 * `outagePolicy: null` is a REAL state, not a missing value: it means nobody
 * chose a policy for this repository (it was connected before the choice
 * existed). The effective behaviour is `fail_open`, but reporting `fail_open`
 * would say someone picked it.
 */
export interface PlatformEvalCheckRepo {
  id: string;
  /** `owner/repo`, canonicalized by the platform. */
  repo: string;
  enabled: boolean;
  /** The eval suite this repository's pull requests run. */
  suiteId: string | null;
  projectId: string | null;
  outagePolicy: "fail_open" | "fail_closed" | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/** What `GET /organizations/{id}/eval-check-repos` answers. */
export interface PlatformEvalCheckRepos {
  organizationId: string;
  /**
   * Whether GitHub Checks is available for this organization at all. FALSE and
   * "available, nothing connected" are different situations, and only one of
   * them is fixed by connecting a repository — so it travels rather than being
   * flattened into an empty list.
   */
  available: boolean;
  /** The repositories already connected. */
  items: PlatformEvalCheckRepo[];
  /**
   * The repositories the MCPJam GitHub App can reach — the choices a connect
   * has.
   *
   * `null` means the question could not be ASKED: the lookup itself failed
   * (GitHub unreachable, or the call errored). The already-connected `items`
   * above still stand — they need no GitHub call.
   *
   * `[]` means it WAS asked and came back with nothing. That covers two
   * situations the platform does not distinguish: the App is installed but
   * reaches no repository, and this deployment has no App installation at all.
   * If a connect is failing and this is empty, check the installation before
   * assuming a permissions problem.
   */
  connectable: Array<{ repo: string }> | null;
}

/** `201` response of `POST /organizations/{id}/eval-check-repos`. */
export interface PlatformEvalCheckRepoConnected {
  id: string;
  organizationId: string;
  projectId: string;
  suiteId: string;
  repo: string;
  outagePolicy: "fail_open" | "fail_closed";
}

/** Receipt for an eval run analysis request. 202. */
export interface PlatformEvalRunInsightsRequested {
  runId: string;
  projectId: string;
  status: "pending";
}

/** Receipt for cancelling an eval run's analysis. */
export interface PlatformEvalRunInsightsCanceled {
  runId: string;
  projectId: string;
  canceled: true;
}

/** Receipt for a findings build. 202: poll `insights.unifiedFindings.job`. */
export interface PlatformEvalRunFindingsBuildRequested {
  runId: string;
  projectId: string;
  status: "pending";
}

/**
 * Receipt for an eval-run judge request. 202 — grading runs async. Poll the run
 * detail's `judges.goalCompletion` rather than re-requesting.
 */
export interface PlatformEvalRunJudgeRequested {
  runId: string;
  projectId: string;
  status: "pending";
}

/** LLM analysis over a whole wave. Requested explicitly; produced async. */
// ── Swarm run insights ──────────────────────────────────────────────────────
//
// A SWARM RUN is the batch of sibling goal runs launched together — what the
// product has called it since the Swarms surface shipped, and what the UI's
// `/swarms/:id` route already addresses. The API called it a `wave`, and the
// stored column is `swarmRunGroupId`. Only the public name moves; the column
// does not.

export interface PlatformSwarmRunInsights {
  swarmRunId: string;
  /** pending | completed | failed. Poll rather than re-requesting. */
  status: "pending" | "completed" | "failed";
  /** Directed lane. Null until generation completes. */
  insights: unknown | null;
  /**
   * Discovery lane — what the model noticed unprompted. Null while only the
   * directed lane has finished, which is a normal intermediate state.
   */
  discovery: unknown | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

/** Receipt for a swarm-run-insights request. 202: scheduled, not done. */
export interface PlatformSwarmRunInsightsRequested {
  swarmRunId: string;
  projectId: string;
  status: "pending";
}

export interface PlatformSwarmRunInsightsCanceled {
  swarmRunId: string;
  projectId: string;
  canceled: true;
}

/**
 * @deprecated Use {@link PlatformSwarmRunInsights}. Returned by the deprecated
 * `get_wave_insights` operation, which calls the deprecated `/waves` route.
 */
export interface PlatformWaveInsights {
  waveId: string;
  /** pending | completed | failed. Poll rather than re-requesting. */
  status: "pending" | "completed" | "failed";
  /** Directed lane. Null until generation completes. */
  insights: unknown | null;
  /**
   * Discovery lane — what the model noticed unprompted. Null while only the
   * directed lane has finished, which is a normal intermediate state.
   */
  discovery: unknown | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

/** @deprecated Use {@link PlatformSwarmRunInsightsRequested}. */
export interface PlatformWaveInsightsRequested {
  waveId: string;
  projectId: string;
  status: "pending";
}

/** @deprecated Use {@link PlatformSwarmRunInsightsCanceled}. */
export interface PlatformWaveInsightsCanceled {
  waveId: string;
  projectId: string;
  canceled: true;
}

/**
 * What the caller may do in a project, so an agent on a static surface can
 * check before it plans rather than discovering a 403 mid-task.
 *
 * DESCRIPTIVE. Every enforcement point still runs on the write path; a stale
 * answer here produces the same clean denial it always would.
 */
export interface PlatformCapabilities {
  projectId: string;
  organizationId: string | null;
  /** Organization role: guest | member | admin | owner. */
  role: string;
  projectRole: string;
  /** Which channel the server resolved this request to. */
  surface: string;
  features: {
    sandboxes: {
      enabled: boolean;
      /** off | dark | enforce. Only `enforce` turns a disabled flag into a refusal. */
      mode: string;
      enforced: boolean;
      reason?: string;
    };
    /**
     * Whether you can start conformance runs. Absent on a deployment that
     * does not report it, which means unknown, not off.
     */
    conformance?: { enabled: boolean };
  };
  plan: {
    name: string;
    limits: Record<string, unknown>;
    features: Record<string, unknown>;
  } | null;
  /**
   * The eval vocabulary this deployment understands: what a request sending
   * `x-mcpjam-eval-vocabulary: 2` may spell, and the legacy spellings such a
   * body may still use per canonical field. Absent on a deployment that
   * predates the negotiation, which then speaks only vocabulary 1.
   */
  vocabulary?: {
    version: number;
    evaluatorKinds: string[];
    assertionKinds: string[];
    /**
     * Canonical field name → the legacy spellings a vocabulary-2 body may
     * still use for it. Keyed by name rather than declared field-by-field
     * so this type does not spell the canonical names before the platform
     * operations do — the vocabulary codemod reads this file, and a canonical
     * name written here ahead of its rename step is what that scanner exists
     * to refuse.
     */
    fields: Record<string, string[]>;
  };
  /**
   * The resource-noun VALUE vocabulary this deployment understands: what a
   * request sending `x-mcpjam-api-vocabulary: 2` reads back. Absent on a
   * deployment that predates the negotiation, which then speaks only
   * vocabulary 1.
   *
   * SEPARATE from `vocabulary` above, which is eval-scoped by name and moves
   * on its own schedule. A deployment may advertise one without the other.
   */
  apiVocabulary?: {
    version: number;
    /**
     * Value family → (stored spelling → canonical spelling). A family with no
     * renamed member is absent rather than empty, so a client can read
     * "nothing moves here" from the shape.
     */
    values: Record<string, Record<string, string>>;
    /**
     * Permalink resource type → the pre-rename keys that resolve to the same
     * route. Listed apart from `values` because these are table KEYS, not a
     * per-request projection: both spellings resolve at all times, and which
     * one a response carries follows the OPERATION rather than the header.
     */
    resourceTypes: Record<string, string[]>;
  };
  /**
   * The booleans to branch on. Note that the exposure-REDUCING ones
   * (`cancelGoalRun`, `unpublishStudy`) stay true for an org
   * that has lost the beta — losing the feature is exactly when stopping it
   * matters most.
   */
  can: {
    readSwarms: boolean;
    readUserTesting: boolean;
    writeSwarms: boolean;
    /** Launching a goal run. Spends hosted model credits. */
    launchGoalRun: boolean;
    /** Stopping a goal run. Ungated by design — see above. */
    cancelGoalRun: boolean;
    /** @deprecated Use {@link launchGoalRun}. Emitted alongside it until GA. */
    launchJourneyRun: boolean;
    /** @deprecated Use {@link cancelGoalRun}. Emitted alongside it until GA. */
    cancelJourneyRun: boolean;
    /** Publishing an environment as a study. Admin-only, and beta-gated. */
    publishStudy: boolean;
    /** Taking a live study down. Ungated by design — see above. */
    unpublishStudy: boolean;
    /** @deprecated Use {@link publishStudy}. Emitted alongside it until GA. */
    publishUserTestingScenario: boolean;
    /** @deprecated Use {@link unpublishStudy}. Emitted alongside it until GA. */
    unpublishUserTestingScenario: boolean;
    /**
     * Mode changes, member invites/removals, link rotation, renames — the
     * scenario controls an ordinary MEMBER can use. Guest execution is not
     * covered here; it is the one exposure control that needs admin, and it
     * has its own key below.
     */
    changeUserTestingExposure: boolean;
    /** The guest-execution spend caps. Genuinely project-admin upstream. */
    manageUserTestingGuestExecution: boolean;
    requestInsights: boolean;
    /** Reading eval suites, runs, iterations and traces. */
    readEvals: boolean;
    /** Authoring suites and cases — every eval write short of deleting. */
    writeEvalSuites: boolean;
    launchEvalRun: boolean;
    /**
     * Deleting a suite SOMEONE ELSE created — the project admin tier. The
     * creator of a suite may always delete it whatever their role, so a
     * `false` here does not mean you cannot delete your own.
     */
    deleteAnyEvalSuite: boolean;
    /** Same tier and same creator exception, for runs. */
    deleteAnyEvalRun: boolean;
    /**
     * Whether the trace export surface is open. Export still filters row by
     * row against the caller, so this is not a promise that every session in
     * the project lands in the file.
     */
    exportEvalTraces: boolean;
  };
}

/** A generated persona draft. Nothing is persisted until you create it. */
export interface PlatformPersonaDraft {
  name: string;
  role: string;
  notes?: string;
  [field: string]: unknown;
}

/** Draft output from the generation endpoints. Shape varies by request. */
export interface PlatformGenerationDrafts {
  [field: string]: unknown;
}

// ── User testing ────────────────────────────────────────────────────────────

/** One session a visitor had with a published scenario. SUMMARY, not transcript. */
/** @deprecated Use {@link PlatformStudySession}. */
export interface PlatformUserTestingSession {
  /** The address for the transcript route. */
  id: string;
  chatSessionId: string;
  messageCount: number;
  /** First message only. The transcript is a separate, explicit read. */
  preview: string;
  modelId?: string;
  toolCallCount?: number;
  /** The visitor abandoned mid-flow because a server demanded auth. */
  authInterrupted?: boolean;
  visitor: {
    displayName?: string;
    segment?: string;
    authType?: "signedIn" | "guest";
    recency?: "new" | "returning";
    deviceKind?: string;
    language?: string;
  };
  feedback: {
    rating: number | null;
    comment: string | null;
    count: number;
  };
  theme?: { id: string; label: string | null; keywords: string[] };
  startedAt: number;
  lastActivityAt: number;
}

/** One projected transcript message. Tool payloads and blobs are dropped. */
export interface PlatformTranscriptMessage {
  role: string;
  text: string;
  toolName?: string;
  createdAt?: number;
}

/**
 * A session's transcript, paged.
 *
 * The stored blob URL is never returned: it is a direct handle with no further
 * authorization, so handing it out would turn one authorized read into an
 * unbounded, unrevocable one.
 */
/**
 * @deprecated Use {@link PlatformStudySessionDetail}, which spells the owning
 * id `studyId`. NOT an alias: this shape's `scenarioId` is what the deprecated
 * route still sends.
 */
export interface PlatformUserTestingSessionDetail {
  id: string;
  scenarioId: string;
  chatSessionId: string | null;
  modelId: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  /**
   * `null` — never 0 — when the transcript could not be read, which is why
   * this is nullable and the list DTO's is not. Zero would be a claim the
   * visitor said nothing, the opposite of what an unreadable blob means, and a
   * caller that only checked `messageCount` would act on it.
   */
  messageCount: number | null;
  /**
   * True when the stored conversation could not be read. Distinct from an
   * empty `messages`, which means the visitor genuinely said nothing.
   */
  transcriptUnavailable?: boolean;
  messages: PlatformTranscriptMessage[];
  nextCursor?: string;
}

/**
 * Scenario metadata after an update.
 *
 * NO `accessVersion`, deliberately: a mode change bumps it upstream, but the
 * envelope the route re-reads does not carry the new value, so the field was
 * null on every response while documenting itself as the revocation signal.
 * The publish response (`PlatformScenario`) carries the real one.
 */
/** @deprecated Use {@link PlatformStudyUpdated}. */
export interface PlatformUserTestingScenario {
  id: string;
  projectId: string;
  name: string | null;
  description: string | null;
  mode: string | null;
}

/**
 * Scenario detail — the read shape, widened with the environment link and
 * the insights envelope.
 */
/** @deprecated Use {@link PlatformStudyDetail}. */
export interface PlatformUserTestingScenarioDetail
  extends PlatformUserTestingScenario {
  environmentId: string | null;
  /**
   * Present when the caller may have it. The envelope is gated on workspace
   * MEMBERSHIP while the scenario itself is visible more widely, so a
   * lower-privilege viewer gets the scenario without this field rather than
   * an error — same degradation as an older server that cannot produce one.
   */
  insights?: PlatformInsightsEnvelope;
}

/** Guest execution caps — the spend dial for anonymous visitors. */
export interface PlatformGuestExecution {
  enabled: boolean;
  computerEnabled: boolean;
  sharedSkillsEnabled: boolean;
  dailyCreditCap: number;
  dailyComputerStartCap: number;
  maxConcurrentComputers: number;
  harnessEnabled?: boolean;
  dailyHarnessSpendCapMicros?: number;
  dailyHarnessCallCap?: number;
  maxConcurrentHarnessRuns?: number;
}

/**
 * @deprecated Use {@link PlatformStudyInsightsRequested}, which spells the
 * owning id `studyId`. NOT an alias, for the same reason.
 */
export interface PlatformUserTestingInsightsRequested {
  scenarioId: string;
  projectId: string;
  windowId: string;
  status: "pending";
}

// ---------------------------------------------------------------------------
// Server connections
// ---------------------------------------------------------------------------

/**
 * One saved server a URL could refer to, offered when it matches more than one.
 *
 * Present only on an `AMBIGUOUS_SERVER` error. Without it that refusal is a
 * dead end on every surface that is not a browser: the caller is told to
 * re-send with a `serverId` and has no way to discover which ids exist.
 */
export interface PlatformServerConnectionCandidate {
  id: string;
  name: string;
  /** Redacted — query values are replaced, because a keyed-endpoint URL's
   * query can be the credential itself. */
  url: string;
}

export interface PlatformServerConnectionError {
  code: string;
  message: string;
  /** Whether retrying THIS request could succeed. False for a denied consent
   * or an unsupported auth method, where only a different action helps. */
  retryable: boolean;
  candidates?: PlatformServerConnectionCandidate[];
}

/**
 * The state of one "connect this MCP server" request.
 *
 * Returned by every server-connection route, so a caller polls the same shape
 * it created. `handoffUrl` is the exception that proves the rule: it appears
 * only in the CREATE response, because the raw handoff token exists exactly
 * once and nothing stores it.
 */
export interface PlatformServerConnection {
  connectionRequestId: string;
  status:
    | "discovering"
    | "awaiting_project"
    | "awaiting_authorization"
    | "authorizing"
    | "validating"
    | "ready"
    | "failed"
    | "expired"
    | "cancelled";
  /**
   * Where the user finishes in a browser. Present for BOTH
   * `awaiting_project` and `awaiting_authorization` — choosing a project needs
   * a page just as much as granting consent does.
   *
   * TREAT THIS AS PRIVATE. It is a capability for one person: never post it to
   * a shared channel, and never let a model echo it into prose.
   */
  handoffUrl?: string;
  expiresAt: string;
  projectId?: string;
  serverId?: string;
  server?: {
    id: string;
    name: string;
    url: string;
    enabled: boolean;
  };
  error?: PlatformServerConnectionError;
}

/** Body for `POST /server-connections`. */
export interface PlatformServerConnectionCreateBody {
  url: string;
  projectId?: string;
  /** Disambiguates when a project has several saved servers on one URL. */
  serverId?: string;
  /** Used only when a server row is created; ignored on reuse. */
  name?: string;
  reauthorize?: boolean;
}

// ── Directory readiness ─────────────────────────────────────────────────

/**
 * The words the public vocabulary uses.
 *
 * Never `anthropic`/`chatgpt`/`meta`: a caller writes what the product says,
 * and the product says "Claude directory readiness", "OpenAI plugin
 * directory" and "Muse".
 */
export type PlatformReadinessKind = "claude" | "openai" | "muse";

/**
 * The submission shapes a HOSTED run may grade.
 *
 * The package shapes are real and are deliberately absent here: they need an
 * upload the API cannot receive, and they run on the local CLI. Listing them
 * in this type would let a caller write a request the server refuses.
 */
export type PlatformReadinessSubmissionMode =
  | "mcp-only"
  | "mcp-imported-skills";

export type PlatformReadinessLaneStatus = "ready" | "not-ready" | "incomplete";

/**
 * Every lane any publisher grades, as one union.
 *
 * Claude uses five of these, OpenAI seven and Muse four; the union is their sum rather
 * than two types, because a client renders a run whose publisher it learns at
 * runtime. Spelled out rather than left as `string` so a `switch` over lane
 * copy is exhaustiveness-checked — a lane added here becomes a compile error
 * at every renderer instead of an unlabelled row in production.
 */
export type PlatformReadinessLane =
  | "runtime-compatibility"
  | "directory-policy"
  | "optional-features"
  | "submission-artifacts"
  | "experience-insights"
  | "plugin-package"
  | "release-contract"
  | "tool-policy";

/**
 * What one lane managed to look at, reported separately from what it found.
 *
 * A lane with zero violations and zero evaluated checks is not a pass, and
 * publishing the denominator is the only way to keep those apart.
 */
export interface PlatformReadinessLaneCoverage {
  lane: PlatformReadinessLane;
  status: PlatformReadinessLaneStatus;
  evaluated: number;
  notEvaluated: number;
  notApplicable: number;
  /** Named inputs the caller could supply to close the gap. */
  missingInputs: string[];
}

export interface PlatformReadinessStageResult {
  stage: "technical-preflight" | "submission-ready";
  status: PlatformReadinessLaneStatus;
  lanes: PlatformReadinessLane[];
}

/**
 * The model-observation axis, INDEPENDENT of the run's own status.
 *
 * `billing_limit_reached` is the value a client keys a top-up prompt on — it
 * is machine-readable precisely so nobody has to string-match `detail`.
 *
 * `platform_cap_reached` is its deliberate opposite: MCPJam's own daily budget
 * for observations is spent. Observations are MCPJam-paid, so there is nothing
 * for the customer to buy, and a client must NOT offer a top-up for it.
 */
export interface PlatformReadinessObservationState {
  status:
    | "not-requested"
    | "pending"
    | "completed"
    | "billing-blocked"
    | "provider-failed"
    | "invalid-output";
  reason?: PlatformReadinessObservationReason;
  detail?: string;
}

export interface PlatformReadinessRun {
  id: string;
  readinessKind: PlatformReadinessKind;
  /** Null only on rows written before the field existed. */
  serverId: string | null;
  serverUrl: string;
  submissionMode: PlatformReadinessSubmissionMode | null;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  overallStatus: PlatformReadinessLaneStatus | null;
  lanes: PlatformReadinessLaneCoverage[];
  stages: PlatformReadinessStageResult[];
  authMode: "headless" | "interactive" | "provided-token" | null;
  capabilities: string[];
  attemptCount: number;
  /**
   * The run stopped on the server and waits for the person who started it:
   * `resumeReadinessRun` runs it again with their credentials. Only they can.
   * Absent from deployments older than the field: read it as `false`.
   */
  resumable?: boolean;
  terminalReason: string | null;
  errorMessage: string | null;
  policySnapshotDate: string | null;
  engineVersion: string | null;
  sdkVersion: string | null;
  includeLlmObservations: boolean;
  llmObservations: PlatformReadinessObservationState;
  hasReport: boolean;
  reportUrl: string | null;
  /** The directory submission the run graded; `null` for a run started from a server. */
  submissionId: string | null;
  /** The submission's revision when the run was requested: the answers it graded. */
  submissionRevision: number | null;
  /** The stored plugin version a ChatGPT plugin submission's run grades; `null` otherwise. */
  pluginVersionId: string | null;
  /** The submission's test plan revision whose calls the run makes; `null` when it names none. */
  testPlanRevision: number | null;
  createdAt: number;
  updatedAt: number;
}

/** The `202` receipt. Poll the run detail; do not re-POST. */
export interface PlatformReadinessRunReceipt {
  runId: string;
  projectId: string;
  serverId: string;
  readinessKind: PlatformReadinessKind;
  /**
   * The run's status at the moment the start returned.
   *
   * `pending` for a fresh start. For a DEDUPED start it is whatever the
   * existing run is already at — which may be `completed`, because an
   * idempotency key replayed hours later names a run that finished long ago.
   * Reporting `pending` unconditionally would send such a caller into a poll
   * loop for a result it could already read.
   */
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  /** True when an idempotency key replayed an existing run. */
  deduped: boolean;
  includeLlmObservations: boolean;
}

export interface PlatformOpenAIReadinessStartBody
  extends PlatformReadinessStartBody {
  /**
   * The DECLARED submission shape. REQUIRED, and never inferred.
   *
   * Inference reads a forgotten package as `mcp-only`, which reports the
   * package lane not-applicable — turning a missing input into a clean bill of
   * health.
   */
  submissionMode: PlatformReadinessSubmissionMode;
}

/**
 * Body for a Muse start: the replay guard only.
 *
 * No `includeLlmObservations` — Muse has no observation catalogue and the
 * platform refuses the opt-in — and no submission mode, which belongs to the
 * OpenAI plugin directory.
 */
export type PlatformMuseReadinessStartBody = Pick<
  PlatformReadinessStartBody,
  "idempotencyKey"
>;
