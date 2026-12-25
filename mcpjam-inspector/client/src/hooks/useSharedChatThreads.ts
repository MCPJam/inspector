import type { RequestedModelSelection } from "@mcpjam/sdk/browser";
import type { CreditRecovery } from "@mcpjam/sdk/contract";
import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import { useQuery } from "convex/react";
import { useArtifactQuery } from "@/lib/artifact-query";
import type { HostSnapshot } from "@/lib/host-snapshot";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceWidgetRenderObservationView,
} from "@/shared/eval-trace";
import type { SessionReadiness } from "@/components/scenarios/session-readiness";
import type { ChatSessionStageDerivation } from "@/components/shared/user-value-chain/user-value-chain-types";
// Type-only import, so the SharedChatThread import on the other side is not a
// runtime cycle. One declaration of the backend contract, not two.
import type { SessionCriteria } from "@/lib/swarm-api";
import type { SessionSentiment } from "@/hooks/scenario-usage-filters";
import type { MintedPageToolRecord } from "@/shared/declared-tools";
import type { EventAtTurn } from "@/shared/event-at-turn";

export type SharedChatSourceType = "scenario" | "swarm";

export interface SharedChatThread {
  _id: string;
  sourceType: SharedChatSourceType | "direct" | "eval";
  projectId?: string;
  journeyRunId?: string;
  surface?: "preview" | "share_link";
  shareId?: string;
  scenarioId?: string;
  chatSessionId: string;
  serverId?: string;
  userId?: string;
  visitorDisplayName?: string;
  modelId?: string;
  /** The last turn's model selection, effort included; absent on older sessions. */
  modelSelection?: RequestedModelSelection | null;
  messageCount: number;
  firstMessagePreview?: string;
  startedAt: number;
  lastActivityAt: number;
  messagesBlobUrl?: string;
  /** Frozen model/server/tool context, loaded only for trace viewers. */
  recordedContext?: Record<string, unknown>;
  /** Saved project server names keyed by serverId, when loaded with recordedContext. */
  serverNamesById?: Record<string, string>;
  /**
   * Flat projections of the session's per-turn ratings, carrying the
   * WORST-TURN policy: `feedbackRating` is the minimum rating across the
   * session's turns and `feedbackComment` is that turn's comment. The backend
   * maps them from `chatSessions.feedback.{min, worstComment}`; they stay flat
   * because every filter and sort in `scenario-usage-filters.ts` reads them.
   */
  feedbackRating?: number | null;
  feedbackComment?: string | null;
  feedbackCount?: number;
  /**
   * The full rollup, for DISPLAY (average across N ratings). Absent on rows
   * from an older backend, which is why the flat fields above stay the filter
   * surface rather than being replaced by this.
   */
  feedback?: {
    count: number;
    avg: number;
    min: number;
    hasComment: boolean;
    worstComment?: string;
    latestRating: number;
    latestAt: number;
    /**
     * Thumb tallies, when the session was rated with the thumbs widget. Both
     * are absent on star-only sessions AND on any summary written before
     * thumbs existed, and the backend emits each only when non-zero — so
     * `count - up - down` is how many star rows the session has, and a
     * non-zero remainder is what makes a session "mixed".
     */
    thumbUpCount?: number;
    thumbDownCount?: number;
  } | null;
  toolCallCount?: number;
  /** OAuth or permission flow interrupted the session. */
  authInterrupted?: boolean;
  // Sandbox usage-insights fields (populated only for sandbox sessions).
  themeClusterId?: string;
  themeClusterLabel?: string;
  themeKeywords?: string[];
  deviceKind?: "desktop" | "mobile" | "tablet" | "bot";
  userAgentFamily?: string;
  authType?: "signedIn" | "guest";
  visitorRecency?: "new" | "returning";
  visitorSegment?: string;
  language?: string;
  /**
   * Goal facets, written by the cluster rebuild. All optional and all absent on
   * sessions that predate the goal/outcome split — absence means "not
   * analyzed", which is a different claim from the `unclear` outcome, so the UI
   * must not substitute a default for a missing field.
   */
  outcome?: "completed" | "partial" | "unresolved" | "errored" | "unclear";
  outcomeConfidence?: number;
  friction?: string;
  /**
   * Model-inferred user sentiment. Absent until a run at signals version 2+.
   * Derived from the shared contract rather than restated, so a change to the
   * closed list cannot leave thread data and the filters disagreeing.
   */
  sentiment?: SessionSentiment;
  /** Deterministic evidence, recorded beside the outcome and never folded in. */
  terminalToolError?: boolean;
  /**
   * Emergent theme per signal axis. `themeClusterId` above is the goal one,
   * kept under its original name so existing readers keep working.
   */
  behaviorClusterId?: string;
  behaviorClusterLabel?: string;
  outcomeClusterId?: string;
  outcomeClusterLabel?: string;
  sentimentClusterId?: string;
  sentimentClusterLabel?: string;
  /** Multi-label trajectory tags, derived from the transcript (no model call). */
  behaviorTags?: string[];
  /**
   * Where this session's insight analysis stands, from `getSession` only.
   * `owed`: nothing has run yet, the automatic pass is still coming.
   * `provisional`: analyzed before the outcome could be asserted; the outcome
   * follows once the session has been quiet for 30 minutes. Both are what
   * Analyze now changes. Absent from older backends.
   */
  analysisPhase?:
    | "owed"
    | "analyzing"
    | "deferred"
    | "provisional"
    | "final"
    | "failed"
    | "guest"
    | "none";
  /** Collapsed tool route, e.g. `search→get`. `no_tools` when none ran. */
  pathKey?: string;
  /**
   * The hostConfigId that was active on the scenario's referenced host
   * when this session opened. Pinned at session-insert time; survives
   * host edits forward so the UI can show "this session ran against
   * config rev #N". Use `useSessionHistoricalHostConfig` to resolve it
   * to model / server / etc.
   */
  hostConfigIdAtStart?: string;
  /**
   * Replay configuration recorded on the session. For a SYNTHETIC (swarm)
   * session, BE-5 derives the plugin fields SERVER-SIDE from the journey run's
   * immutable target snapshot — never from anything the runner sends — so they
   * are provenance about the run, not a claim the caller could make.
   *
   * Only the plugin fields are declared: `getSession` spreads the whole
   * session document, and re-mirroring the rest of the resume config here
   * would create a second, drifting copy of a contract that already has one.
   *
   * `pluginServerIds` is a SIBLING of the ordinary server selection, never
   * merged into it, for the same reason it is on the journey snapshot: a
   * plugin-materialized id inside a resumable selection would outlive the
   * plugin's own lifecycle controls. Anything that resumes must re-gate them
   * (decision D2) rather than reconnecting on the strength of this record.
   */
  resumeConfig?: {
    pluginVersions?: Array<{
      pluginId: string;
      pluginVersionId: string;
      name: string;
      bundleHash: string;
    }>;
    pluginServerIds?: string[];
  };
  /** AI-generated scenario session. Drives the "Synthetic" badge + filter. */
  synthetic?: boolean;
  personaId?: string;
  personaLabel?: string;
  synthesisRunId?: string;
  /**
   * Phase 1 deterministic readiness. The list query (`listByScenario`) returns
   * the compact `status`/`verdict`/`issueCount` signal; the detail query
   * (`getSession`) returns the full record with denormalized findings.
   */
  readiness?: SessionReadiness;
  /**
   * Compact deterministic rubric verdict (mirrors `chatSessions.criteria`).
   * Absent on scenario threads and on swarm threads whose run carried no
   * rubric — those render no criterion chip rather than a misleading 0/0.
   */
  criteria?: SessionCriteria;
  /**
   * Goal-completion judge verdict for SWARM sessions — the compact
   * denormalized `chatSessions.goalScore` subset (see backend
   * `convex/swarmJudge.ts`). Absent on non-swarm sessions and before the
   * first grading; `getSession` spreads the whole doc so this flows through.
   */
  goalScore?: {
    status?: string;
    generationId?: string;
    score?: number;
    passed?: boolean;
    threshold?: number;
    reason?: string;
    error?: string;
  };
  /**
   * How the swarm run that produced this session ENDED, from the backend's
   * `journeyRunAttempts` row (detail query only — `getSession`).
   *
   * Only a 'succeeded' attempt may be promoted to a test case, and the
   * transcript persists whatever the outcome, so this is the ONLY thing that
   * distinguishes a session the promote gate will accept from one it always
   * refuses. Read `undefined` (older backend) and `null` (non-swarm source, or
   * a swarm row no attempt claimed) as "cannot vouch for this" rather than as
   * permission — the backend refuses either way, this field only decides
   * whether the UI offers the action.
   */
  runAttemptStatus?:
    | "pending"
    | "running"
    | "succeeded"
    | "failed"
    | "rate_limited"
    | null;
  /**
   * WHY that attempt ended where it did, from the same row (detail query
   * only). A session refused before it said anything has no transcript to
   * explain itself, so this is the only record of the refusal. `undefined` on
   * a backend that predates the field; `null` when none was recorded.
   */
  runAttemptErrorCode?: string | null;
  runAttemptErrorMessage?: string | null;
  /**
   * A credit refusal's structured step, stored on the same row (detail query
   * only). The message above has its URLs scrubbed, so the step's link comes
   * from here. Absent when the attempt stored none or the backend predates it.
   */
  runAttemptRecovery?: CreditRecovery;
  /**
   * Swarm list rows only: the session's attempt ended without recording a
   * single message, so it never ran (`swarmSessionNeverRan`). Resolved from the
   * row's verdict when the list is built; absent everywhere else, where
   * `runAttemptStatus` answers the same question.
   */
  neverRan?: boolean;
  /**
   * The session's derived user-value chain (`chatSessions.stageDerivation`).
   *
   * Absent on every session written before D8 and on any the analyzer has not
   * been asked about; that absence is UNMEASURED and the chain panel renders
   * it as such. `getSession` spreads the whole doc, so this flows through
   * without a query change.
   */
  stageDerivation?: ChatSessionStageDerivation;
}

/**
 * The pinned historical hostConfig a session was opened against — the
 * shape the chip / "view config" deep-link reads from. Backend resolves
 * `chatSessions.hostConfigIdAtStart` through the (append-only)
 * hostConfigs table, so even after the host has rotated forward the
 * row this points at is still readable.
 */
export interface SessionHistoricalHostConfig
  extends Omit<HostSnapshot, "hostStyle"> {
  hostConfigId: string;
  hostStyle: string;
  modelId: string;
  /** The session's last-turn selection (effort included), when it recorded one. */
  modelSelection?: RequestedModelSelection | null;
  systemPrompt: string;
  temperature: number;
  requireToolApproval: boolean;
  serverIds: string[];
  optionalServerIds: string[];
  serverCount: number;
  /** Name of the host the scenario *currently* references, if any. */
  currentHostName: string | null;
}

export function useSessionHistoricalHostConfig({
  sessionId,
}: {
  sessionId: string | null;
}) {
  const config = useQuery(
    "chatSessions:getSessionHistoricalHostConfig" as any,
    sessionId ? ({ sessionId } as any) : "skip",
  ) as SessionHistoricalHostConfig | null | undefined;

  return { config };
}

export interface SharedChatWidgetSnapshot {
  _id: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  serverId: string;
  uiType: "mcp-apps" | "openai-apps";
  resourceUri?: string;
  widgetCsp: Record<string, unknown> | null;
  widgetPermissions: Record<string, unknown> | null;
  widgetPermissive: boolean;
  prefersBorder: boolean;
  widgetHtmlUrl?: string | null;
}

export function useSharedChatThreadList({
  sourceId,
}: {
  sourceType?: SharedChatSourceType;
  sourceId: string | null;
}) {
  const queryArgs = sourceId
    ? ({ scenarioId: sourceId, limit: 50, includeInternal: true } as any)
    : "skip";

  const threads = useQuery("chatSessions:listByScenario" as any, queryArgs) as
    | SharedChatThread[]
    | undefined;

  return { threads };
}

export function useSharedChatThread({
  threadId,
  includeRecordedContext = false,
}: {
  threadId: string | null;
  includeRecordedContext?: boolean;
}) {
  // Carries the transcript's short-lived artifact link.
  const thread = useArtifactQuery<SharedChatThread | null>(
    "chatSessions:getSession",
    threadId
      ? {
          sessionId: threadId,
          ...(includeRecordedContext ? { includeRecordedContext: true } : {}),
        }
      : "skip",
  );

  return { thread };
}

export function useSharedChatWidgetSnapshots({
  threadId,
}: {
  threadId: string | null;
}) {
  const snapshots = useArtifactQuery<SharedChatWidgetSnapshot[]>(
    "chatSessions:getWidgetSnapshots",
    threadId ? { sessionId: threadId } : "skip",
  );

  return { snapshots };
}

export interface SharedChatTurnTrace {
  runUnloadedToolCalls?: boolean;
  engineVersion?: string;
  turnId: string;
  promptIndex: number;
  startedAt: number;
  endedAt: number;
  finishReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  spanCount: number;
  modelId?: string;
  requestPayloadsBlobUrl?: string | null;
  spansBlobUrl?: string | null;
  /** The `webmcp_*` page tools this turn advertised; see `ChatHistoryTurnTrace`. */
  pageToolsAtTurn?: MintedPageToolRecord[];
  /** Harness turns only: the MCP route the turn ran on; see `ChatHistoryTurnTrace`. */
  harnessMcpAtTurn?: HarnessMcpAtTurn;
  /** The MCP event that started this turn; see `ChatHistoryTurnTrace`. */
  eventAtTurn?: EventAtTurn;
}

export function useSharedChatTurnTraces({
  threadId,
}: {
  threadId: string | null;
}) {
  const traces = useArtifactQuery<SharedChatTurnTrace[]>(
    "chatSessions:getSessionTurnTraces",
    threadId ? { sessionId: threadId } : "skip",
  );

  return { traces };
}

export interface SharedChatTurnScore {
  key: string;
  turnId?: string;
  promptIndex?: number;
  dataType: "numeric" | "categorical" | "boolean";
  value?: number;
  stringValue?: string;
  comment?: string;
  source: "end_user" | "member" | "eval";
  createdAt: number;
  updatedAt: number;
}

/**
 * Every score on a session, for the PM-facing detail view — the per-turn stars
 * a tester left, joined to the transcript by `promptIndex`.
 *
 * Returned in prompt order by the backend, so a caller can zip it against the
 * adapted messages without re-sorting.
 */
export function useSharedChatTurnScores({
  threadId,
}: {
  threadId: string | null;
}) {
  const scores = useQuery(
    "sessionScores:listBySession" as any,
    threadId ? ({ sessionId: threadId } as any) : "skip",
  ) as SharedChatTurnScore[] | undefined;

  return { scores };
}

export interface SessionBrowserArtifacts {
  widgetRenderObservations: EvalTraceWidgetRenderObservationView[];
  browserInteractionSteps: EvalTraceBrowserInteractionStepView[];
  /**
   * Session-scoped replay `.webm`, resolved server-side. Present (as `null`) on
   * the artifact-less shape too, so a replay surface branches on data rather
   * than on `undefined`.
   */
  videoUrl: string | null;
}

/**
 * Browser-rendered MCP App artifacts for a session — render observations,
 * Computer Use steps, and the replay video — written by the synthetic-session
 * runner. Sorted and url-resolved server-side; empty arrays / null video for
 * sessions without browser artifacts (live visitor sessions, pre-feature runs).
 */
export function useSessionBrowserArtifacts({
  threadId,
}: {
  threadId: string | null;
}) {
  const artifacts = useArtifactQuery<SessionBrowserArtifacts>(
    "chatSessions:getBrowserArtifacts",
    threadId ? { sessionId: threadId } : "skip",
  );

  return { artifacts };
}
