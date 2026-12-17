/**
 * Swarm (journey-execution) client contract — the ONE place the Swarms surface
 * reaches the backend.
 *
 * Centralizes: (1) the Inspector REST launch call (`POST /api/web/swarm/…`),
 * (2) the project-scoped Convex query NAMES the UI subscribes to (Convex
 * codegen doesn't run in the inspector, so these are string-keyed `as any`
 * reads — keeping the names here stops them scattering through the component),
 * and (3) the response DTOs those reads/writes return. Mirrors the backend
 * `convex/journeyExecution/*` + `convex/{personas,journeys,journeyRuns}` by
 * hand (two-repo layout).
 */
import type { RequestedModelSelection } from "@mcpjam/sdk/browser";
import type {
  SwarmSessionVerdict,
  JourneyRunVerdictSummary,
  SwarmReport,
} from "@mcpjam/sdk/contract";
import { swarmSessionNeverRan } from "@mcpjam/sdk/contract";
import { invalidateSwarmSponsorshipAllowance } from "@/lib/swarm-sponsorship-allowance-store";
import { authFetch } from "@/lib/session-token";
import { notifyMCPJamLimitError } from "@/lib/mcpjam-limit";
import { WebApiError } from "@/lib/apis/web/base";
import { SIGN_IN_REQUIRED_CODE } from "@/lib/sign-in-required";
import type { NormalizedError } from "@mcpjam/sdk/browser";
import { isNormalizedError } from "@mcpjam/sdk/browser";
import type { SharedChatThread } from "@/hooks/useSharedChatThreads";
import type { SwarmStreamEvent } from "@/shared/swarm-stream-events";
import {
  parseFundingChangedDetails,
  parseFundingSummary,
  SWARM_FUNDING_CHANGED_CODE,
  type SwarmFundingChangedDetails,
  type SwarmFundingSummary,
} from "@/shared/swarm-sponsorship";
import type { LaunchRecordView, SwarmLaunchReply, SwarmMcpTraffic } from "@/shared/swarm-launch";
import type { SwarmOverviewSwarmRun } from "@/lib/swarm-run-view";

// ── Convex query names (string-keyed reads) ─────────────────────────────────
export const SWARM_QUERIES = {
  listPersonas: "personas:listPersonas",
  personaTrackRecord: "personas:getPersonaTrackRecord",
  listJourneysByPersona: "journeys:listJourneysByPersona",
  getJourney: "journeys:getJourney",
  journeyRollup: "journeys:getJourneyRollup",
  listHosts: "hosts:listHosts",
  listJourneyRuns: "journeyRuns:listJourneyRuns",
  /** Single run by id — prefer this over paging `listJourneyRuns` when the id is known. */
  getJourneyRun: "journeyRuns:getJourneyRun",
  /**
   * Why a wave's sessions never ran, from the attempts that refused them
   * (#5188). The findings wire counts those sessions; only the attempt rows
   * know the reason. See {@link RunLaunchFailures}.
   */
  listRunLaunchFailures: "journeyRuns:listRunLaunchFailures",
  listSessionsByJourneyRun: "journeyRuns:listSessionsByJourneyRun",
  /** Flat Sessions-tab default: all swarm sessions in the project. */
  listSessionsByProject: "journeyRuns:listSessionsByProject",
  /** Sessions-tab persona filter (narrows the project feed). */
  listSessionsByPersona: "journeyRuns:listSessionsByPersona",
  /** Sessions-tab metric strip aggregates (project-wide or persona-scoped). */
  getSwarmSessionMetrics: "journeyRuns:getSwarmSessionMetrics",
  listRunningPersonaRefIds: "journeyRuns:listRunningPersonaRefIds",
  /** Deterministic rubric scorecard for one run (run detail panel). */
  getRunScorecard: "journeyRuns:getRunScorecard",
  /** Overview tab: recent runs grouped by journey + rubric-derived findings. */
  getSwarmOverview: "journeyRuns:getSwarmOverview",
  /**
   * Deterministic anomaly candidates for ONE wave (Insights tab). Keyed on the
   * durable `swarmRunGroupId` — legacy time-clustered waves have no key and no
   * signals. Cheap (session-row denormalizations only), safe as a live
   * subscription.
   */
  getWaveSignals: "swarmWaveInsights:getWaveSignals",
  /** Lane A generated insights for one wave (null ⇒ never requested). */
  getWaveInsights: "swarmWaveInsights:getWaveInsights",
  /** Project-wide durable findings registry (joined to a wave by fingerprint). */
  listSwarmFindings: "swarmWaveInsights:listSwarmFindings",
  /** Project environments picker (env-based journeys — flag-gated UI). */
  listEnvironments: "projectEnvironments:listEnvironments",
  /**
   * Pre-run credit estimate for the next run of a journey (flag-gated UI,
   * fetched lazily on tooltip open — never as a live subscription).
   */
  /**
   * The project's standing clustering settings, plus which tier they came
   * from. Resolved server-side through the same path the rebuild uses, so the
   * create flow's picker cannot show one thing while the automatic post-run
   * rebuild does another.
   */
  getSwarmInsightsTuning: "chatSessions:getSwarmInsightsTuning",
  /**
   * One swarm run, with the launch that starts its goals (swarm names:
   * `launch.goals`). New Swarm's progress rows read the launch from it, so a
   * reload shows how far the server got. See {@link SwarmRunLaunchView}.
   */
  getSwarmRun: "swarmRuns:getSwarmRun",
} as const;

// ── Convex mutation names (string-keyed writes) ─────────────────────────────
export const SWARM_MUTATIONS = {
  /** Kick off Lane A generation for a terminal wave (`force` to regenerate). */
  requestWaveInsights: "swarmWaveInsights:requestWaveInsights",
  cancelWaveInsights: "swarmWaveInsights:cancelWaveInsights",
  /** Sentry-ignore a finding; survives the finding re-firing in later waves. */
  dismissFinding: "swarmWaveInsights:dismissFinding",
  undismissFinding: "swarmWaveInsights:undismissFinding",
  /**
   * Stop an in-flight run. Membership-gated backend-side; idempotent, and it
   * throws `CONFLICT` for a run that already settled on its own. Shipped in the
   * backend with no caller — the Swarms UI had no stop control at all, so a run
   * launched by mistake could only be waited out.
   */
  cancelJourneyRun: "journeyRuns:cancelJourneyRun",
} as const;

// ── Convex action names (string-keyed calls) ────────────────────────────────
export const SWARM_ACTIONS = {
  /** Source-agnostic promote-dialog detail read (`convex/chatSessionPromote.ts`). */
  getChatSessionPromoteDetail: "chatSessionPromote:getChatSessionPromoteDetail",
} as const;

// ── DTOs ────────────────────────────────────────────────────────────────────

/** Terminal + in-flight states a journey run can surface in the UI. */
/**
 * A run's status AS DISPLAYED. Not identical to the stored one.
 *
 * The backend stores five statuses (`running` … `rate_limited`) and records
 * two special endings as a MARKER on `error` rather than as a status:
 * `canceled` (someone stopped it) and `stale_runner` (the runner went silent
 * and the watchdog settled it). Both leave `status: "failed"`.
 *
 * That is a deliberate backend decision — a status literal would have to be
 * threaded through `recomputeRunSummaries` and every exhaustive switch, for a
 * distinction only presentation cares about — but it means a UI reading
 * `status` alone paints a deliberate stop bright red as a failure. `stale` was
 * already in this union and NOTHING ever produced it: the chip's `case "stale"`
 * has been dead since it was written. Use `journeyRunDisplayStatus` to get one
 * of these from a run.
 */
export type JourneyRunStatus =
  | "running"
  | "completed"
  | "partial"
  | "failed"
  | "rate_limited"
  // Display-only, derived from the `error` marker. See above.
  | "canceled"
  | "stale"
  // Display-only: `running` with the report's `undecidedReason` at
  // `gradingPending` — execution is over, the grades are not in yet.
  | "grading";

export interface JourneyRunSummary {
  total: number;
  succeeded: number;
  failed: number;
  rateLimited: number;
}

export interface JourneyHostSummary {
  hostId: string;
  /**
   * Opaque execution-target id (Project Environments). Present on fresh runs
   * (both `host:`- and `environment:`-shaped — treated as OPAQUE, never
   * parsed); absent on historical pre-environments rows. Two same-host env
   * targets produce two summary rows distinguished only by this.
   */
  targetId?: string;
  total: number;
  succeeded: number;
  failed: number;
  rateLimited: number;
}

/**
 * Permissive mirror of one `snapshot.hosts[]` execution target — ONLY the
 * fields the UI joins on for per-target display (label + session-id identity).
 * The full pinned spec stays server-side.
 */
export interface JourneySnapshotTarget {
  hostId: string;
  hostName?: string;
  targetId?: string;
  /** Present on ENVIRONMENT-based targets; the session-id mint and env labels
   * key on this — never on `targetId`. */
  environmentRef?: { environmentId: string; name: string; revision: number };
  serverAttachmentId?: string;
  /** The model this target ran, frozen at launch. */
  modelId?: string;
  /** The selection behind `modelId` (carries its effort); absent ⇒ legacy. */
  resolvedSelection?: RequestedModelSelection | null;
}

/**
 * NOTE: a project environment row is `ProjectEnvironmentView` from
 * `@/hooks/useProjectEnvironments` — the ONE client mirror. Import it from
 * there; do not redeclare the shape here. A second copy is how
 * `pluginVersionIds` went missing and a phantom `hostName` appeared.
 */

/**
 * Aggregated goal-completion judge rollup — backend `GoalScoreSummary`
 * (`convex/lib/swarmJudge.ts`). `avgScore` averages COMPLETED verdicts only.
 */
export interface GoalScoreRollup {
  gradedCount: number;
  passedCount: number;
  avgScore: number | null;
  pendingCount?: number;
  failedCount?: number;
}

/**
 * Compact per-session judge verdict — the denormalized
 * `chatSessions.goalScore` subset (full verdict lives on the check row).
 */
export interface SessionGoalScore {
  status?: string;
  score?: number;
  passed?: boolean;
  threshold?: number;
  reason?: string;
  error?: string;
}

/**
 * One attempt's own terminal record (`journeyRunAttempts`), mirrored by hand
 * from the backend `JourneyRunAttemptDto`.
 *
 * This is the EXECUTION plane. The `chatSessions` row a swarm cell also reads
 * is the session lifecycle, and it stays `active` long after an attempt has
 * been refused — so the matrix must resolve its outcome from here, never from
 * the session status alone.
 */
export interface JourneyRunAttempt {
  chatSessionId: string | null;
  hostId: string;
  targetId: string | null;
  sessionIdx: number;
  status: "pending" | "running" | "succeeded" | "failed" | "rate_limited";
  errorCode: string | null;
  /** Human string; historical rows may still hold a raw provider payload, so
   * render through `humanizeSwarmAttemptError`. */
  errorMessage: string | null;
  /**
   * The session's execution record — what the target model actually ran on
   * (backend `lib/executionRecord.ts`). Absent on sessions recorded before
   * it existed. Read through `readExecutionRecord`, never trusted raw.
   */
  execution?: unknown;
}

/**
 * Why one run's sessions never ran — `journeyRuns:listRunLaunchFailures`,
 * mirrored by hand from the backend `RunLaunchFailures`. Only runs with at
 * least one session that never ran are returned.
 */
export interface RunLaunchFailures {
  runId: string;
  /** Sessions whose attempt ended without recording a single message. */
  sessionsNotRun: number;
  /** Every attempt the run planned. */
  sessionsTotal: number;
  /** Distinct (code, message) reasons, most common first, at most three. */
  reasons: Array<{
    errorCode: string | null;
    /** Render through `humanizeSwarmAttemptError`, like the attempt row. */
    errorMessage: string | null;
    /** Server ID extracted from the failure message, when one was named. */
    serverId?: string;
    /** Saved project server name, else raw serverId, when a server was named. */
    serverName?: string;
    count: number;
  }>;
}

export interface JourneyRun {
  cancelRequested?: boolean;
  cleanupPending?: boolean;
  verdictSummary?: JourneyRunVerdictSummary;
  report?: SwarmReport;
  _id: string;
  status: JourneyRunStatus | string;
  /**
   * Free-form ending marker. `"canceled"` and `"stale_runner"` are the two
   * that change how a run should be PRESENTED — see `JourneyRunStatus`.
   */
  error?: string;
  summary: JourneyRunSummary;
  hostSummaries: JourneyHostSummary[];
  /** Per-attempt outcomes. Absent on runs read before the field shipped. */
  attempts?: JourneyRunAttempt[];
  /**
   * Immutable run snapshot (the full run doc rides `listJourneyRuns`). Only
   * the target-join subset is mirrored; permissive so older rows (no
   * `targetId`/`environmentRef`) stay valid.
   */
  snapshot?: {
    hosts?: JourneySnapshotTarget[];
    /**
     * Sessions the run fans out PER EXECUTION TARGET. Optional: rows written
     * before the field was renamed from `sessionsPerHost` carry the old name
     * until the backfill runs, and the running matrix already defaults to 1.
     */
    sessionsPerTarget?: number;
  };
  /** Judge rollup for this run's sessions (absent until first grading). */
  goalScoreSummary?: GoalScoreRollup;
  /**
   * Durable wave id shared by every run of one co-launched swarm (see
   * {@link LaunchJourneyRunArgs.swarmRunGroupId}). Absent on legacy runs.
   */
  swarmRunGroupId?: string;
  createdAt: number;
}

/**
 * A single synthetic session row — the backend `JourneySessionDto` returned by
 * `journeyRuns:listSessionsBy*` page items. The row identifier is `id`
 * (`s._id` under the hood). List-card fields (`messageCount`, previews,
 * persona labels) power the Swarms Sessions tab; `readiness` /
 * `goalScore` are the server-denormalized subsets the badges read.
 */
export interface JourneySessionRow {
  verdict?: SwarmSessionVerdict;
  observations?: Array<{
    evaluatorId: string;
    predicateType: string;
    role: "advisory" | "required";
    status: "passed" | "failed" | "pending" | "unavailable";
  }>;
  /** `s._id` — the id `ShareUsageThreadDetail` opens + the deep-link threadId. */
  id: string;
  chatSessionId: string;
  projectId: string;
  hostId: string;
  personaRefId?: string;
  /** Parent journey run — required for `buildSwarmPath` session deep links. */
  journeyRunId?: string;
  journeyRefId?: string;
  status?: string;
  modelId?: string;
  startedAt: number;
  lastActivityAt?: number;
  messageCount?: number;
  firstMessagePreview?: string;
  personaLabel?: string;
  visitorDisplayName?: string;
  synthetic?: boolean;
  conversation?: {
    goal: string;
    clientName?: string;
    hostStyle?: string;
    modelId?: string;
    serverNames?: string[];
  };
  /** Server-denormalized readiness subset (see `session-readiness.tsx`). */
  readiness?: {
    status?: string;
    verdict?: string;
    issueCount?: number;
  };
  /** Per-server availability resolved with saved serverName (absent on old runs). */
  serverAvailability?: SessionServerAvailabilityEntry[];
  /** Server-denormalized judge verdict subset (see `swarmJudge.ts` backend). */
  goalScore?: SessionGoalScore;
  /**
   * Compact deterministic rubric verdict (mirrors `chatSessions.criteria`).
   * Absent ⇒ the run carried no rubric, or the session predates grading —
   * the matrix renders no chip at all rather than a misleading 0/0.
   */
  criteria?: SessionCriteria;
}

/** Mirrors `chatSessions.criteria` in the backend schema. */
export interface SessionCriteria {
  status: "pending" | "completed" | "failed";
  generation: number;
  /** Criteria this session was CLAIMED against; present in all three states. */
  criterionIds?: string[];
  /** Present on `completed` only. */
  results?: Array<{ criterionId: string; passed: boolean }>;
  gradedAt?: number;
}

/** One row of the run scorecard — mirrors `journeyRuns.getRunScorecard`. */
export interface RunScorecardCriterion {
  criterionId: string;
  label?: string;
  /** Predicate discriminator — the fallback label when `label` is unset. */
  kind: string;
  passCount: number;
  failCount: number;
  /** Claimed but unfinished, including a runner that died mid-grade. */
  pendingCount: number;
  /** Sessions whose GRADING broke — not sessions that failed the criterion. */
  failedGradingCount: number;
}

export interface RunScorecard {
  criteria: RunScorecardCriterion[];
  sessionsTotal: number;
  sessionsGraded: number;
}

// ── Swarms Overview (`journeyRuns:getSwarmOverview`) ────────────────────────
//
// Hand-mirrored from the backend `SwarmOverview` DTO (two-repo layout). The
// field list here IS the contract — the panel's tests type their fixtures
// against these interfaces so a backend rename forces a fixture edit rather
// than silently rendering `NaN%`.

/**
 * One failing rubric criterion on a journey's LATEST run.
 *
 * `failCount` is over `sessionsGraded`, never the run's session total: grading
 * is asynchronous, so a run with 15 sessions and 4 graded reads "4 of 4", not
 * "4 of 15". Severity is NOT a field — it is derived client-side from
 * `failCount` vs `sessionsGraded`, and only when that denominator is nonzero.
 */
export interface SwarmOverviewFinding {
  criterionId: string;
  /** Author-supplied name from the run's PINNED rubric; absent ⇒ format `kind`. */
  label?: string;
  /** Predicate discriminator — the fallback label. */
  kind?: string;
  failCount: number;
  pendingCount: number;
  failedGradingCount: number;
  /** Denominator: sessions carrying a completed rubric verdict. */
  sessionsGraded: number;
  /** Consecutive runs (latest included) failing this criterion. Always ≥ 1. */
  runStreak: number;
}

/** Compact pinned execution target — mirrors backend `SwarmOverviewTarget`. */
export interface SwarmOverviewTarget {
  hostName: string;
  modelId: string;
  /**
   * `comparisonKey` of the target's selection (the bare `modelId` when
   * default). Absent on older backends — read `targetKey ?? modelId`.
   */
  targetKey?: string | null;
  /** Present when the target resolved from a project environment. */
  environmentName?: string;
}

export type SessionServerAvailabilityStatus =
  | "healthy"
  | "transient_recovered"
  | "slow_tool_timeout"
  | "single_isolated_error"
  | "down_until_end";

export interface SessionServerAvailabilityEntry {
  serverId: string;
  serverName: string;
  mcpServerName?: string;
  totalCalls: number;
  answeredCalls: number;
  unansweredCalls: number;
  endedUnanswered: boolean;
  answeringAtEnd: boolean;
  status: SessionServerAvailabilityStatus;
  primaryErrorType?: string;
  primaryErrorReason?: string;
  slowToolName?: string;
}

export interface RunServerAvailabilityEntry {
  serverId: string;
  serverName: string;
  mcpServerName?: string;
  warn: boolean;
  affectedSessions: number;
  totalSessions: number;
  unansweredCalls: number;
  primaryErrorType?: string;
  primaryErrorReason?: string;
  slowToolName?: string;
}

export interface RunServerAvailabilitySummary {
  totalSessions: number;
  analyzedSessions: number;
  servers: RunServerAvailabilityEntry[];
  updatedAt: number;
}

export interface SwarmOverviewRun {
  cancelRequested?: boolean;
  cleanupPending?: boolean;
  executionVenue?: "hosted" | "local" | "mixed";
  verdictSummary?: JourneyRunVerdictSummary;
  report?: SwarmReport;
  runId: string;
  journeyRefId: string;
  journeyName: string;
  /** Relaunching an archived journey throws server-side — disable Run again. */
  journeyArchived: boolean;
  personaName: string;
  createdAt: number;
  /**
   * Durable wave id, present once the launching client and backend both carry
   * it. The Overview groups on this and falls back to the `createdAt` window
   * only for runs without one, so legacy rows render exactly as before.
   */
  swarmRunGroupId?: string;
  /**
   * Authored swarm name, present once the backend carries it. Absent for runs
   * launched outside a swarm and on older backends, so the wave title keeps its
   * short-id fallback rather than rendering an empty heading.
   */
  swarmName?: string;
  /** Names resolved from the saved targets' server IDs. */
  serverNames?: string[];
  status: string;
  summary: JourneyRunSummary;
  goalScoreSummary?: GoalScoreRollup;
  /** Per-server availability rollup for this goal run (absent on old runs). */
  serverAvailabilitySummary?: RunServerAvailabilitySummary;
  /**
   * Failing rubric criteria for this run. Today the backend populates these on
   * each journey's LATEST run in the overview window only (`[]` on older rows);
   * the Overview accordion still mounts the empty copy for those older runs.
   */
  findings: SwarmOverviewFinding[];
  /**
   * Pinned snapshot hosts (deduped, launch order). Optional so older backends
   * that omit the field still render (Client / Model columns show —).
   */
  targets?: SwarmOverviewTarget[];
}

export interface SwarmOverviewTrendPoint {
  dayStartMs: number;
  gradedCount: number;
  passedCount: number;
  passRate: number;
}

export interface SwarmOverview {
  runs: SwarmOverviewRun[];
  /**
   * The swarm runs the overview's runs and launches make up, newest first,
   * with the state the run page shows. A swarm run's `runIds` name entries of
   * `runs`; a launch that has started no goal run yet has none.
   */
  swarmRuns: SwarmOverviewSwarmRun[];
  runsConsidered: number;
  goalCompletion: {
    gradedCount: number;
    passedCount: number;
    /** `null` when nothing in the window is graded — render "—", never 0%. */
    passRate: number | null;
    runsWithGrades: number;
    trend: SwarmOverviewTrendPoint[];
  };
}

// ── Wave signals (deterministic anomaly candidates) ─────────────────────────
//
// Hand-mirrored from `convex/lib/swarmAnomalyMiner.ts` (two-repo layout). One
// candidate = one place trouble concentrates in a wave's matrix — a tool, a
// criterion, an environment/host, a persona, or a journey. Counts, ids, and
// exemplar links are backend-computed; the client only phrases them.

export type SwarmWaveDetectorId =
  | "tool_errors"
  | "server_outage"
  | "hallucinated_tool"
  | "criterion_fail"
  | "target_failures"
  | "persona_struggles"
  | "marginal_pass"
  | "turn_cap_grind"
  | "error_recovered_pass"
  | "token_outlier"
  | "latency_outlier"
  | "no_tools_used"
  | "approval_unanswered";

export interface SwarmWaveSignalCandidate {
  detector: SwarmWaveDetectorId;
  /** Identity component (toolName / serverId / criterionId / environmentId / hostId /
   * personaRefId / journeyRefId) — stable across waves; never a label. */
  subjectKind:
    | "tool"
    | "server"
    | "criterion"
    | "environment"
    | "host"
    | "persona"
    | "journey";
  subjectId: string;
  /** Display-only. */
  subjectLabel: string;
  affectedSessions: number;
  sliceTotal: number;
  /** Detector-specific magnitude (count, rate, median, p95…). */
  metric?: number;
  /** Same magnitude over the REST of the wave, for relative detectors. */
  waveMetric?: number;
  /** Worst-first sessions exhibiting the anomaly (bounded). */
  exemplarSessionIds: string[];
  /** Clean sessions from the same slice, newest-first (bounded). */
  contrastSessionIds: string[];
  severityScore: number;
}

/**
 * Launch outcomes for one execution target of the wave — REPORTING, not a
 * finding.
 *
 * A target that refused connections or throttled the wave has no session to
 * open and says nothing about the MCP server's tool contract, so it travels
 * beside the candidates rather than among them. `failed` and `rateLimited`
 * stay separate: a throttled wave is not a broken server.
 */
export interface SwarmWaveTargetHealth {
  subjectKind: "environment" | "host";
  subjectId: string;
  subjectLabel: string;
  attempted: number;
  succeeded: number;
  failed: number;
  rateLimited: number;
}

/** Result of `swarmWaveInsights:getWaveSignals` (null ⇒ unknown wave id). */
export interface SwarmWaveSignals {
  candidates: SwarmWaveSignalCandidate[];
  /** Per-target launch outcomes, worst-first. Optional: a server deployed
   * before the field existed omits it. */
  targetHealth?: SwarmWaveTargetHealth[];
  sessionCount: number;
  /** Sessions with no usable readiness analysis (pending/failed/absent). */
  unanalyzedSessionCount: number;
  judgeCoverage: { graded: number; total: number };
  /** The wave session scan hit its cap; counts cover a subset. */
  truncated: boolean;
  /** Most sessions unanalyzed — treat every count as partial. */
  lowConfidence: boolean;
  /** Every run of the wave has left `running`. */
  terminal: boolean;
}

// ── Run insights (Lane A: generated explanation over the signals) ───────────
//
// Hand-mirrored from `convex/lib/swarmWaveInsightsValidators.ts`. The split
// between backend-owned and model-owned fields is the whole contract: counts,
// ids, and evidence links are computed server-side; only `rootCause`,
// `recommendation`, `confidence`, and `summary` come from a model, merged onto
// the backend rows by fingerprint. The model is deliberately given no field
// for describing the problem — the UI renders the signal's own deterministic
// sentence for that.

export interface SwarmWaveInsightCandidate {
  /** `<detector>:<subjectKind>:<subjectId>` — joins to a registry finding. */
  fingerprint: string;
  detector: SwarmWaveDetectorId | string;
  subjectKind: string;
  subjectId: string;
  subjectLabel: string;
  affectedSessions: number;
  sliceTotal: number;
  metric?: number;
  waveMetric?: number;
  /** Failing sessions the model actually read. */
  evidenceSessionIds: string[];
  /** Passing sessions from the same slice, for contrast. */
  contrastSessionIds: string[];
  /** Planned evidence that did not fit the budget. */
  evidenceTruncated: boolean;
  /** Registry lifecycle at generation time (`new`/`recurring`/`regressed`…). */
  findingStatus?: string;
  /**
   * @deprecated No longer written or rendered. The UI shows each signal's own
   * deterministic description, so a model-written restatement of it was two
   * sentences saying one thing. Present only on rows generated before that
   * change.
   */
  claim?: string;
  rootCause: string;
  recommendation: string;
  confidence: "low" | "medium" | "high";
}

export interface SwarmWaveInsights {
  summary: string;
  generatedAt: number;
  modelUsed: string;
  providerKey: string;
  /** The wave this one was compared against, when a baseline existed. */
  baselineSwarmRunGroupId?: string;
  judgeCoverage: { graded: number; total: number };
  sessionCount: number;
  unanalyzedSessionCount: number;
  truncated: boolean;
  lowConfidence: boolean;
  candidates: SwarmWaveInsightCandidate[];
  /** Signals past the narration cap — counts only, never silently dropped. */
  unnarratedCandidates: Array<{
    fingerprint: string;
    detector: string;
    subjectLabel: string;
    affectedSessions: number;
    sliceTotal: number;
  }>;
}

/**
 * Lane B — what an open-ended read of a session sample noticed that no metric
 * measures. A SIBLING of the Lane A payload, never merged into it: different
 * evidence class (model-noticed vs deterministically detected), and it may be
 * absent on a perfectly good Lane A result.
 */
export interface SwarmWaveDiscoveryFinding {
  /** `suggested_check` proposes a rubric criterion; otherwise an observation. */
  kind: "observation" | "suggested_check";
  slug: string;
  title: string;
  detail: string;
  /** Sessions the finding was drawn from (resolved backend-side). */
  sessionIds: string[];
  confidence: "low" | "medium" | "high";
  /** Present only when the named tool really appears in the wave. */
  suggestedCheck?: { type: "toolCalledAtLeastOnce"; toolName: string };
}

export interface SwarmWaveDiscovery {
  generatedAt: number;
  modelUsed: string;
  providerKey: string;
  sampledSessionIds: string[];
  findings: SwarmWaveDiscoveryFinding[];
}

/** Lifecycle envelope returned by `getWaveInsights`. */
export interface SwarmWaveInsightsDto {
  status: "pending" | "completed" | "failed";
  insights: SwarmWaveInsights | null;
  /** Absent against a backend that predates Lane B. */
  discovery?: SwarmWaveDiscovery | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

/** A durable finding in the project registry (Sentry model). */
export interface SwarmFinding {
  findingId: string;
  fingerprint: string;
  dimension: string;
  subjectKind: string;
  subjectId: string;
  subjectLabel: string;
  status: "new" | "recurring" | "resolved" | "regressed";
  firstSeenAt: number;
  lastSeenAt: number;
  lastSeenGroupId: string;
  /** Distinct waves this finding has fired in. */
  occurrenceCount: number;
  resolvedAt: number | null;
  dismissedAt: number | null;
  updatedAt: number;
}

/**
 * One daily trend bucket for the Sessions metric strip sparklines. Mirrors
 * `convex/lib/swarmSessionMetrics.ts` `SwarmSessionMetricsPoint` (hand-kept).
 */
export interface SwarmSessionMetricsPoint {
  dayStartMs: number;
  sessionCount: number;
  toolErrorRate: number | null;
  avgToolCallsPerSession: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  avgTokensPerSession: number | null;
}

/**
 * Aggregated Sessions-tab metrics returned by
 * `journeyRuns:getSwarmSessionMetrics`. Mirrors the backend `SwarmSessionMetrics`
 * (hand-kept, two-repo layout). Every average is null-safe: metrics with no
 * sample come back `null` (rendered as "—"), never a misleading zero.
 */
export interface SwarmSessionMetrics {
  sessionCount: number;
  analyzedCount: number;
  truncated: boolean;
  toolCallCount: number;
  toolErrorCount: number;
  toolErrorRate: number | null;
  sessionsWithToolErrors: number;
  topFailingTool: { toolName: string; errorCount: number } | null;
  avgToolCallsPerSession: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  avgTokensPerSession: number | null;
  tokenSampleCount: number;
  trend: SwarmSessionMetricsPoint[];
}

/**
 * Map a journey session list row into the shape `ShareUsageThreadList` /
 * scenario Sessions cards expect. Swarm sessions are always synthetic for
 * badge purposes even if an older row omitted the flag.
 */
export function journeySessionRowToThread(
  row: JourneySessionRow,
  fallbackPersonaName?: string,
): SharedChatThread {
  const displayName =
    row.visitorDisplayName ??
    row.personaLabel ??
    fallbackPersonaName ??
    "Swarm session";
  return {
    _id: row.id,
    sourceType: "swarm",
    chatSessionId: row.chatSessionId,
    visitorDisplayName: displayName,
    modelId: row.modelId,
    messageCount: row.messageCount ?? 0,
    firstMessagePreview: row.firstMessagePreview,
    startedAt: row.startedAt,
    lastActivityAt: row.lastActivityAt ?? row.startedAt,
    synthetic: row.synthetic ?? true,
    personaId: row.personaRefId,
    personaLabel: row.personaLabel ?? fallbackPersonaName,
    readiness: row.readiness as SharedChatThread["readiness"] | undefined,
    ...(row.serverAvailability
      ? { serverAvailability: row.serverAvailability }
      : {}),
    // Without this the shared criterion matcher sees a graded swarm session as
    // having no stamp at all and classifies it `ungraded`.
    criteria: row.criteria,
    goalScore: row.goalScore,
    // A session refused before it said anything has no preview, so without
    // this its row reads like any other. Unknown stays unknown: without a
    // verdict, or without a message count to read, there is no claim to make,
    // and an absent count must not be read as zero messages.
    ...(row.verdict && typeof row.messageCount === "number"
      ? {
          neverRan: swarmSessionNeverRan(
            row.verdict.lifecycle,
            row.messageCount,
          ),
        }
      : {}),
  };
}

export type SwarmSessionRunGroup = {
  /** Group key — a `journeyRunId` (by run) or `journeyRefId` (by goal). */
  runId: string | null;
  rows: JourneySessionRow[];
  latestActivityAt: number;
};

function groupSwarmSessionsByKey(
  rows: JourneySessionRow[],
  keyFor: (row: JourneySessionRow) => string | null | undefined,
): SwarmSessionRunGroup[] {
  const byKey = new Map<string | null, JourneySessionRow[]>();
  for (const row of rows) {
    const key = keyFor(row) ?? null;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(row);
    else byKey.set(key, [row]);
  }

  return Array.from(byKey.entries())
    .map(([runId, groupRows]) => {
      const sorted = [...groupRows].sort(
        (a, b) =>
          (b.lastActivityAt ?? b.startedAt) - (a.lastActivityAt ?? a.startedAt),
      );
      return {
        runId,
        rows: sorted,
        latestActivityAt: Math.max(
          ...sorted.map((row) => row.lastActivityAt ?? row.startedAt),
        ),
      };
    })
    .sort((a, b) => b.latestActivityAt - a.latestActivityAt);
}

/** Cluster flat session pages by parent journey run (newest run first). */
export function groupSwarmSessionsByRun(
  rows: JourneySessionRow[],
): SwarmSessionRunGroup[] {
  return groupSwarmSessionsByKey(rows, (row) => row.journeyRunId);
}

/** Cluster flat session pages by goal (`journeyRefId`, newest group first). */
export function groupSwarmSessionsByGoal(
  rows: JourneySessionRow[],
): SwarmSessionRunGroup[] {
  return groupSwarmSessionsByKey(rows, (row) => row.journeyRefId);
}

/**
 * `chatSessionPromote:getChatSessionPromoteDetail` result — the promote
 * dialog's session-servers detail for any promotable sourceType.
 * `usedServerIds` is derived server-side from the stored transcript. The
 * action THROWS on unauthorized access, non-promotable sourceTypes,
 * incomplete swarm run attempts, and unreadable transcripts — adapters
 * surface that as the dialog's detail error.
 */
export interface SwarmSessionPromoteDetail {
  sessionId: string;
  chatSessionId: string;
  sourceType?: string;
  projectId: string | null;
  title: string | null;
  firstMessagePreview: string;
  messageCount: number;
  usedServerIds: string[];
  selectedServers: string[];
  /**
   * The session row's recorded host attribution. Display/compat — prefer
   * `suggestedHostAttachment.namedHostId` when seeding, because on
   * environment-backed scenarios this records the PUBLISH-TIME host while
   * the environment may since have been re-pointed.
   */
  hostId: string | null;
  /**
   * Backend-resolved attachment for the new-suite branch: the host the
   * session actually executes against plus its server set, already
   * environment-aware. Null when the session has no id-shaped selection to
   * donate (transcript-name surfaces), when its host is outside the suite's
   * project, or when the selection is empty. Optional on the wire so the
   * client keeps working against a backend that predates the field.
   */
  suggestedHostAttachment?: {
    namedHostId: string;
    selectedServerIds: string[];
    serverNames: string[];
  } | null;
  /**
   * D8f1. True when promoting this session copies a THIRD PARTY's real words
   * — a real User Testing transcript — into a durable, member-owned artifact.
   * Server-derived; the synthetic carve-out is a policy decision and lives
   * with the policy, not here.
   *
   * Optional on the wire so the dialog keeps working against a backend that
   * predates the field, in which case nothing is asked and nothing is
   * stamped.
   */
  requiresContentTransferAcknowledgement?: boolean;
  /** The policy version an acknowledgement given now is recorded against. */
  contentTransferPolicyVersion?: number;
}

/**
 * `personas:getPersonaTrackRecord` result. The backend rolls the persona's
 * history into aggregate COUNTS + a readiness summary + a few session examples;
 * it does NOT return a succeeded/failed/rateLimited outcome breakdown at the
 * persona level (that lives on the per-journey rollup's `hosts[]`).
 * `readiness` / `sessionExamples` sub-shapes are left permissive on purpose —
 * the contract fixes only the top-level keys.
 */
export interface PersonaTrackRecord {
  personaRefId?: string;
  runCount: number;
  sessionCount: number;
  readiness?: Record<string, unknown>;
  /** Persona-level judge rollup (absent on older backends). */
  goalScore?: GoalScoreRollup;
  sessionExamples?: unknown[];
}

/** One execution TARGET's outcome rollup within {@link JourneyRollup}. Env
 * target rows carry `targetId`; legacy/host rows have none (the backend strips
 * host-shaped target ids so pre-environments rows and fresh host targets group
 * identically). `hostId` is the CURRENT display host. */
export interface JourneyHostRollup {
  hostId: string;
  targetId?: string;
  total: number;
  succeeded: number;
  failed: number;
  rateLimited: number;
  readiness?: Record<string, unknown>;
  /** Per-host judge rollup (absent on older backends). */
  goalScore?: GoalScoreRollup;
}

/**
 * `journeys:getJourneyRollup` result — `{ journeyRefId, runCount, hosts }`.
 * `hosts[]` is the per-host outcome rollup (NOT the old flat `hostSummaries`).
 */
export interface JourneyRollup {
  journeyRefId?: string;
  runCount: number;
  hosts: JourneyHostRollup[];
}

/** Convex pagination envelope. */
export interface Paginated<T> {
  page: T[];
  isDone: boolean;
  continueCursor: string | null;
}

export const DEFAULT_PAGE_SIZE = 10;

// ── REST launch ─────────────────────────────────────────────────────────────

export interface LaunchJourneyRunArgs {
  journeyId: string;
  projectId: string;
  /**
   * One idempotency key per user click, REUSED verbatim if the HTTP call is
   * retried, so a network retry can't spawn a duplicate run. Generate with
   * `crypto.randomUUID()`.
   */
  launchKey: string;
}

export interface LaunchJourneyRunResult {
  runId: string;
  /** How the backend funded the run's conversations, when it reports it. */
  funding?: SwarmFundingSummary;
}

/**
 * Error thrown by {@link launchJourneyRun} carrying the backend HTTP status so
 * the UI can treat a 4xx (multi-host-cap edge, no hosts, duplicate launch) as
 * an inline, user-actionable message rather than a hard failure.
 */
export class LaunchJourneyRunError extends Error {
  readonly status: number;
  /** A model limit the dialog took over. The caller must not also render this
   * message inline — the modal already carries it, with the actions. */
  readonly limitDialogRaised: boolean;
  constructor(
    status: number,
    message: string,
    limitDialogRaised = false,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "LaunchJourneyRunError";
    this.status = status;
    this.limitDialogRaised = limitDialogRaised;
  }
}

/**
 * The error body's `details`, plus the `problems` the AI key policy's launch
 * refusal lists beside its message when the route put them at the top level.
 */
type LaunchErrorBody = Record<string, unknown>;

function detailsWithLaunchProblems(parsed: LaunchErrorBody | null): unknown {
  const details = parsed?.details;
  if (!Array.isArray(parsed?.problems)) return details;
  if (details && typeof details === "object" && !Array.isArray(details)) {
    return "problems" in details
      ? details
      : { ...(details as Record<string, unknown>), problems: parsed.problems };
  }
  return details === undefined
    ? { problems: parsed.problems }
    : { details, problems: parsed.problems };
}

/** A launch answer's JSON body, or `undefined` when it has none. */
async function launchResponseBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    // A proxy's HTML error page or an empty body: the status still answers.
    return undefined;
  }
}

/**
 * The error for a refused launch. The limit dialog is raised HERE, while the
 * body still carries the route's `code` — same reasoning as `postGenerate`: a
 * launch spends model budget like every other action that shows the dialog.
 * No run id and no wave id: a refused launch is the user's own action, and
 * the callers that see `limitDialogRaised` stay silent because the dialog IS
 * their answer.
 */
function launchRefusal(
  status: number,
  body: unknown,
  fallbackMessage: string,
): LaunchJourneyRunError {
  const parsed =
    body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const rawMessage = parsed?.message;
  const message =
    typeof rawMessage === "string" && rawMessage.length > 0
      ? rawMessage
      : fallbackMessage;
  // `code` first, `error` as the fallback: the limit body sets both, and the
  // generic fallback message above would otherwise be all the classifier sees.
  const code =
    typeof parsed?.code === "string"
      ? parsed.code
      : typeof parsed?.error === "string"
        ? parsed.error
        : null;
  const limitDialogRaised = notifyMCPJamLimitError({
    ...(code ? { code } : {}),
    details: body,
    message,
    surface: "swarm",
  });
  const detailsCode = (parsed?.details as Record<string, unknown> | undefined)
    ?.code;
  return new LaunchJourneyRunError(
    status,
    message,
    limitDialogRaised,
    typeof detailsCode === "string" ? detailsCode : (code ?? undefined),
    detailsWithLaunchProblems(parsed),
  );
}

/**
 * Launch a journey run through the Inspector REST route. Resolves with the new
 * `runId` on a 202; throws {@link LaunchJourneyRunError} on any non-2xx so the
 * caller can branch on `.status`.
 */
export async function launchJourneyRun(
  args: LaunchJourneyRunArgs,
): Promise<LaunchJourneyRunResult> {
  const response = await authFetch(
    `/api/web/swarm/journeys/${encodeURIComponent(args.journeyId)}/runs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: args.projectId,
        launchKey: args.launchKey,
      }),
    },
  );

  const body = await launchResponseBody(response);
  if (!response.ok) {
    throw launchRefusal(
      response.status,
      body,
      `Failed to launch goal run (${response.status})`,
    );
  }

  const runId =
    body && typeof body === "object"
      ? (body as { runId?: unknown }).runId
      : undefined;
  if (typeof runId !== "string" || runId.length === 0) {
    throw new LaunchJourneyRunError(
      response.status,
      "Launch accepted but the backend returned no run id",
    );
  }
  const funding = parseFundingSummary(
    (body as { funding?: unknown } | undefined)?.funding,
  );
  invalidateSwarmSponsorshipAllowance();
  return { runId, ...(funding ? { funding } : {}) };
}

// ── REST swarm launch ───────────────────────────────────────────────────────

export type { LaunchRecordView, SwarmLaunchReply };

export interface LaunchSwarmRunArgs {
  projectId: string;
  /** One key per launch, reused on a retry so the server replays it. */
  idempotencyKey: string;
  /** The swarm run to launch again. */
  swarmRun?: string;
  /** With `goals`, the swarm they launch for (New Swarm's own swarm). */
  swarm?: string;
  /**
   * Or the goals themselves: New Swarm's, or a swarm run's from before swarm
   * run ids. Each may set its iterations and environments for this launch
   * only; the saved goal keeps its own.
   */
  goals?: Array<{
    goalId: string;
    iterations?: number;
    environmentIds?: string[];
  }>;
  /**
   * Sponsored conversations the person was shown. Fewer now refuses the
   * launch before anything starts (409 `swarm_funding_changed`), and each run
   * is held to the count the server's preview gives it.
   */
  expectedSponsored?: number;
  mcpTraffic?: SwarmMcpTraffic;
}

/** What New Swarm reads of `swarmRuns:getSwarmRun`: the swarm run's launch. */
export interface SwarmRunLaunchView {
  swarmRunId: string;
  launch: LaunchRecordView | null;
}

/** A refused swarm launch, with its launch record when one was written. */
export class LaunchSwarmRunError extends LaunchJourneyRunError {
  constructor(
    refusal: LaunchJourneyRunError,
    readonly launch?: LaunchRecordView,
  ) {
    const { status, message, limitDialogRaised, code, details } = refusal;
    super(status, message, limitDialogRaised, code, details);
    this.name = "LaunchSwarmRunError";
  }
}

function launchRecordOf(body: unknown): LaunchRecordView | undefined {
  const launch = (body as { launch?: Partial<LaunchRecordView> } | undefined)
    ?.launch;
  return typeof launch?.state === "string" && Array.isArray(launch.goals)
    ? (launch as LaunchRecordView)
    : undefined;
}

/**
 * Launch a whole swarm run; the Inspector starts its goals on the server.
 * Resolves once the first goal's run started, with the launch record; throws
 * {@link LaunchSwarmRunError} on any non-2xx.
 */
export async function launchSwarmRun(
  args: LaunchSwarmRunArgs,
): Promise<SwarmLaunchReply> {
  const response = await authFetch("/api/web/swarm/swarm-runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return await acceptedLaunch(
    response,
    "Couldn't launch the swarm run. Try again.",
    "The swarm run launched, but MCPJam couldn't open it. Find it in this swarm's runs.",
  );
}

/**
 * Finish a stopped or interrupted launch of the caller's own: its goals that
 * did not start launch now, with the keys they were given. Resolves with the
 * launch record once the first goal's run started, or with the record as it
 * stands when the launch is already going; throws {@link LaunchSwarmRunError}
 * on any non-2xx. The page reads the launch live, so nothing else is needed
 * to show it launching again.
 */
export async function resumeSwarmRun(args: {
  projectId: string;
  swarmRunId: string;
}): Promise<SwarmLaunchReply> {
  const response = await authFetch(
    `/api/web/swarm/swarm-runs/${encodeURIComponent(args.swarmRunId)}/resume`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: args.projectId }),
    },
  );
  return await acceptedLaunch(
    response,
    "Couldn't resume the launch. Try again.",
    "The launch resumed, but MCPJam couldn't read where it got to. Reload the page to see it.",
  );
}

/** A launch route's answer: the reply of a 202, else the typed refusal. */
async function acceptedLaunch(
  response: Response,
  refusalFallback: string,
  unreadableMessage: string,
): Promise<SwarmLaunchReply> {
  const body = await launchResponseBody(response);
  const status = response.status;
  if (!response.ok) {
    const refusal = launchRefusal(status, body, refusalFallback);
    throw new LaunchSwarmRunError(refusal, launchRecordOf(body));
  }
  const reply = body as Partial<SwarmLaunchReply> | undefined;
  const launch = launchRecordOf(body);
  if (typeof reply?.swarmRunId !== "string" || !launch) {
    throw new LaunchSwarmRunError(
      new LaunchJourneyRunError(status, unreadableMessage),
    );
  }
  invalidateSwarmSponsorshipAllowance();
  return { ...reply, swarmRunId: reply.swarmRunId, launch };
}

/**
 * The typed reading of a launch refused because the sponsored split moved
 * between the preview the user saw and the launch (`swarm_funding_changed`,
 * HTTP 409). Nothing was created. `undefined` for every other error.
 */
export function fundingChangeOf(
  error: unknown,
): SwarmFundingChangedDetails | undefined {
  if (!(error instanceof LaunchJourneyRunError) || error.status !== 409) {
    return undefined;
  }
  if (error.code !== SWARM_FUNDING_CHANGED_CODE) return undefined;
  return parseFundingChangedDetails(error.details);
}

// ── REST funding preview ────────────────────────────────────────────────────

export interface SwarmFundingPreviewRunInput {
  journeyRefId: string;
  /**
   * What the launch will create the run as. The wizard launches swarms; asked
   * without it the backend resolves the kind from the session count.
   */
  kind?: "swarm" | "user_testing";
  environmentIds?: string[];
  sessionsPerTarget?: number;
}

export interface SwarmFundingPreviewRun extends SwarmFundingSummary {
  targets: Array<{ targetId: string; eligible: boolean; reason?: string }>;
}

export interface SwarmFundingPreview {
  /** False when sponsorship cannot apply here; every conversation uses credits. */
  supported: boolean;
  /** Sponsored conversations left in the caller's allowance. */
  remaining: number;
  granted: number;
  /** One entry per requested run, in order; counts are cumulative in that order. */
  runs: SwarmFundingPreviewRun[];
}

/**
 * How a wave's conversations would be funded, before anything is launched.
 * Read-only. Throws on transport or server failure; callers treat that as "no
 * preview" and launch exactly as they did before sponsorship existed.
 */
export async function fetchSwarmFundingPreview(
  projectId: string,
  runs: SwarmFundingPreviewRunInput[],
  signal?: AbortSignal,
): Promise<SwarmFundingPreview> {
  const response = await authFetch("/api/web/swarm/funding-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, runs }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(`Funding preview failed (${response.status})`);
  }
  const body = (await response.json()) as Partial<SwarmFundingPreview> | null;
  const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : 0;
  return {
    supported: body?.supported === true,
    remaining: count(body?.remaining),
    granted: count(body?.granted),
    runs: Array.isArray(body?.runs)
      ? body.runs.map((run) => ({
          sponsored: count(run?.sponsored),
          credits: count(run?.credits),
          total: count(run?.total),
          targets: Array.isArray(run?.targets)
            ? run.targets.flatMap((target) =>
                target && typeof target.targetId === "string"
                  ? [
                      {
                        targetId: target.targetId,
                        eligible: target.eligible === true,
                        ...(typeof target.reason === "string"
                          ? { reason: target.reason }
                          : {}),
                      },
                    ]
                  : [],
              )
            : [],
        }))
      : [],
  };
}

// ── REST generation ─────────────────────────────────────────────────────────

export interface SwarmGeneratedJourney {
  name?: string;
  goal: string;
}

export interface SwarmGeneratedPersona {
  name: string;
  role: string;
  notes?: string;
}

/**
 * Error thrown by {@link generateSwarmPersona} / {@link generateSwarmJourneys}
 * carrying the backend HTTP status so the dialog can render a 429 quota
 * message (or a 4xx validation reject) inline instead of a hard failure.
 */
export class SwarmGenerateError extends Error {
  readonly status: number;
  /** A model limit the dialog took over. The caller must not also render this
   * message inline — the modal already carries it, with the actions. */
  readonly limitDialogRaised: boolean;
  /**
   * The refusal envelope the route sent, when it had one. A sign-in refusal is
   * read off `details.code` by `signInRemedyMessage` — deliberately NOT a
   * `signInRequired` boolean on this class, which would be a second place the
   * same refusal is recognised, one of which a consumer could read alone and
   * be wrong. `code` is the route's HTTP-shaped one and says nothing about who
   * is asking: a 403 here can also mean "not a member of this project", which
   * signing in does not fix.
   */
  constructor(
    status: number,
    message: string,
    limitDialogRaised = false,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "SwarmGenerateError";
    this.status = status;
    this.limitDialogRaised = limitDialogRaised;
  }
}

async function postGenerate<T>(
  path: string,
  body: unknown,
  fallbackMessage: string,
): Promise<T> {
  const response = await authFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let parsed: unknown = undefined;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const body =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : null;
    const rawMessage = body?.message;
    const message =
      typeof rawMessage === "string" && rawMessage.length > 0
        ? rawMessage
        : `${fallbackMessage} (${response.status})`;
    const code =
      typeof body?.code === "string"
        ? body.code
        : typeof body?.error === "string"
          ? body.error
          : null;
    const normalized = isNormalizedError(body?.normalized)
      ? (body.normalized as NormalizedError)
      : undefined;
    const details =
      body?.details && typeof body.details === "object"
        ? (body.details as Record<string, unknown>)
        : undefined;
    // The backend's own code. The proxy forwards its whole refusal envelope as
    // `details` (`upstreamRefusalRouteError`), so the backend's `code` lives
    // there; the response's TOP-LEVEL `code` is the proxy's HTTP-shaped one —
    // `FORBIDDEN` for every 403, whatever caused it — and "not a member of
    // this project" is a 403 that signing in does not fix.
    const signInRequired =
      typeof details?.code === "string" &&
      details.code.toLowerCase() === SIGN_IN_REQUIRED_CODE.toLowerCase();
    // Raise the top-up dialog HERE, where the body still carries the route's
    // `code`. `SwarmGenerateError` keeps only status + message, so by the time
    // the create flow catches this the limit is no longer identifiable — and
    // it renders as the catalog's "Unknown error" instead.
    const limitDialogRaised = notifyMCPJamLimitError({
      ...(code ? { code } : {}),
      details: parsed,
      message,
      surface: "swarm",
    });
    // The dialog owns this failure, so the error only has to carry the flag
    // that suppresses the card — `normalized` exists to feed that same card.
    if (limitDialogRaised) {
      throw new SwarmGenerateError(response.status, message, true);
    }
    // BEFORE the `normalized` branch. `handleRoute` runs every route error
    // through `mapRuntimeError`, which backfills `normalized`, so on the real
    // proxy response `normalized` is ALWAYS present — a sign-in check placed
    // below it never ran at all, which is how a guest ended up with the generic
    // error card instead of the Sign in control.
    //
    // A consumer is no longer at that branch's mercy: `signInRemedyMessage`
    // reads the envelope off either class. The order still decides which
    // affordance this refusal arrives dressed as, and `normalized` exists to
    // feed the card this one does not want.
    if (signInRequired) {
      throw new SwarmGenerateError(
        response.status,
        message,
        false,
        code ?? undefined,
        details,
      );
    }
    if (normalized) {
      throw new WebApiError(
        response.status,
        code,
        message,
        normalized,
        details,
      );
    }
    throw new SwarmGenerateError(response.status, message);
  }
  return parsed as T;
}

/**
 * Generate one persona + its journey slate, grounded in a server group's
 * captured tool inventory. Two model calls behind one backend request; the
 * caller creates the actual persona/journey rows via the Convex mutations.
 */
/**
 * Exactly one grounding source (server group XOR environment) — the `never`
 * arms make an accidental both/neither fail to type-check at the call site
 * instead of surfacing as the proxy's 400.
 */
export type SwarmGenerationGrounding =
  | { serverAttachmentId: string; environmentId?: never }
  | { environmentId: string; serverAttachmentId?: never };

export async function generateSwarmPersona(
  args: {
    projectId: string;
    journeyCount: number;
  } & SwarmGenerationGrounding,
): Promise<{
  persona: SwarmGeneratedPersona;
  journeys: SwarmGeneratedJourney[];
}> {
  return postGenerate(
    "/api/web/swarm/generate/persona",
    args,
    "Failed to generate persona",
  );
}

/**
 * Generate a SLATE of personas, each with its own journeys, in one request.
 *
 * The batch sibling of {@link generateSwarmPersona} — same endpoint, and
 * `personaCount` is what selects this response shape (its absence keeps the
 * single-persona one). The backend drops any persona whose journey slate
 * failed rather than failing the whole request, so a short slate is a normal
 * partial success; callers should render what came back, not assume
 * `personaCount` entries.
 *
 * `description` is the user's own words about their audience and
 * `existingPersonas` are dedup hints — both optional, both only ever reach the
 * generation prompts.
 */
export async function generateSwarmPersonaBatch(
  args: {
    projectId: string;
    personaCount: number;
    journeyCount: number;
    description?: string;
    existingPersonas?: { name: string; role: string }[];
  } & SwarmGenerationGrounding,
): Promise<{
  personas: {
    persona: SwarmGeneratedPersona;
    journeys: SwarmGeneratedJourney[];
  }[];
}> {
  return postGenerate(
    "/api/web/swarm/generate/persona",
    args,
    "Failed to generate personas",
  );
}

/** Generate a journey slate for an existing persona (fields passed inline). */
export async function generateSwarmJourneys(
  args: {
    projectId: string;
    swarmRefId?: string;
    journeyCount: number;
    persona: SwarmGeneratedPersona;
  } & SwarmGenerationGrounding,
): Promise<{ journeys: SwarmGeneratedJourney[] }> {
  return postGenerate(
    "/api/web/swarm/generate/journeys",
    args,
    "Failed to generate goals",
  );
}

/**
 * Subscribe to the multiplexed SSE stream for a journey run. Events are
 * scoped by `chatSessionId` / `hostId` / `sessionIndex`. Resolves when the
 * stream ends (`run_complete` or disconnect).
 */
export async function streamJourneyRun(
  runId: string,
  onEvent: (event: SwarmStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await authFetch(
    `/api/web/swarm/runs/${encodeURIComponent(runId)}/stream`,
    {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal,
    },
  );

  if (!response.ok) {
    let message = `Failed to stream goal run (${response.status})`;
    try {
      const body = (await response.json()) as {
        message?: string;
        error?: string;
      };
      if (typeof body.message === "string" && body.message.length > 0) {
        message = body.message;
      } else if (typeof body.error === "string" && body.error.length > 0) {
        message = body.error;
      }
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("No response body for swarm run stream");
  }

  const decoder = new TextDecoder();
  let buffer = "";
  const emitSseLine = (line: string) => {
    const trimmedLine = line.trim();
    if (!trimmedLine.startsWith("data: ")) return;
    const data = trimmedLine.slice(6).trim();
    if (!data || data === "[DONE]") return;
    try {
      onEvent(JSON.parse(data) as SwarmStreamEvent);
    } catch {
      // ignore malformed lines
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        emitSseLine(line);
      }
    }
    buffer += decoder.decode();
    for (const line of buffer.split("\n")) {
      emitSseLine(line);
    }
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // ignore
    }
  }
}

/**
 * Deterministic attempt chatSessionId — the SHARED mint (D1), re-exported so
 * the client mirror can never drift from the runner's claim key. Legacy host
 * targets pass `{ hostId }` (byte-identical to the historical form); env
 * targets pass `{ hostId, environmentId }` from `environmentRef.environmentId`.
 */
export {
  swarmAttemptChatSessionId,
  type SwarmSessionTargetIdentity,
} from "@/shared/swarm-session-id";
