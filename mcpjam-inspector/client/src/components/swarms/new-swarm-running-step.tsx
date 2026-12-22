import { invalidateSwarmSponsorshipAllowance } from "@/lib/swarm-sponsorship-allowance-store";
import { notifyMCPJamLimitError } from "@/lib/mcpjam-limit";
import { SWARM_INSUFFICIENT_CREDITS_COPY } from "@/lib/credit-limit-copy";
/**
 * Running step of the New swarm create flow.
 *
 * One row per launched goal, one column per client. Each cell is the persona
 * avatar plus a status line (`Running: {goal}` / `Run completed: …`). Cell
 * state prefers the live SSE stream so the grid updates before Convex session
 * rows land.
 *
 * Click a session chip to watch its live stream in the right pane
 * (`SwarmLiveStreamPane` — same Trace / Chat / Raw surface as Personas).
 *
 * "Open findings" and Leave both exit this watch surface for the swarm's
 * Findings page; the run keeps going. "Stop run" is the control that actually
 * cancels it. A finished (or stopped) run goes to Findings on its own — see
 * `COMPLETION_TOAST_DWELL_MS`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { usePaginatedQuery, useQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { SurfaceLimitNotice } from "@/components/billing/SurfaceLimitNotice";
import {
  buildAutoTopupDeclinedRefusal,
  buildSpendBudgetRefusal,
} from "@/lib/limit-refusal-adapter";
import { toast } from "@/lib/toast";
import { isCreditExhaustion } from "@/shared/credit-exhaustion";
import {
  StopSwarmRunButton,
  useStopSwarmRun,
} from "@/components/swarms/swarm-stop-run";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { SwarmRunningHero } from "@/components/swarms/swarm-running-hero";
import { JourneyHostLogoMark } from "@/components/swarms/journey-host-logo";
import {
  resolveSwarmCellOutcome,
  SwarmLiveStreamPane,
  type SwarmAttemptOutcome,
  type SwarmMatrixCellOutcome,
  type SwarmMatrixSelection,
} from "@/components/swarms/journey-run-results";
import {
  liveSessionTrace,
  swarmCellKey,
  useJourneyRunStream,
  type JourneyRunStreamState,
  type SwarmCellLiveStatus,
} from "@/components/swarms/use-journey-run-stream";
import {
  attemptTargetKey,
  buildSwarmRunTargets,
  findAttemptForSelection,
  findTargetCellForChatSessionId,
  snapshotTargetModelLabels,
  summaryTargetKey,
  type SwarmTargetColumn,
} from "@/components/swarms/swarm-targets";
import { swarmAttemptChatSessionId } from "@/shared/swarm-session-id";
import {
  humanizeSwarmAttemptError,
  isAccountLimit,
  isBusyReservationRefusal,
  isHeldCreditsRefusal,
} from "@/shared/swarm-attempt-error";
import { isSponsoredStopCode } from "@/shared/swarm-sponsorship";
import {
  describeSwarmAttemptFailure,
  providerLabelForModelId,
} from "./session-rate-limit";
import { SwarmMcpTrafficNotice } from "./swarm-mcp-traffic-notice";
import type { SwarmMcpTrafficServer } from "@/shared/swarm-launch";
import {
  DEFAULT_PAGE_SIZE,
  SWARM_QUERIES,
  type JourneyRun,
  type JourneyRunAttempt,
  type JourneySessionRow,
} from "@/lib/swarm-api";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { cn } from "@/lib/utils";
import {
  SwarmPendingLaunchRows,
  type SwarmLaunchRow,
} from "./swarm-launch-progress";
import { clientDisplayName } from "@/lib/client-display-name";

export type SwarmLaunchedRun = {
  runId: string;
  journeyId: string;
  personaId: string;
  personaName: string;
  personaRole: string;
  avatarShape?: number;
  avatarPalette?: number;
  label: string;
  /** Goal name shown on each cell (`Running: {goal}`). Falls back to `label`. */
  goalLabel?: string;
};

export type SwarmRunningColumn = {
  key: string;
  hostId?: string;
  label: string;
  /** The model the column runs, with its effort ("gpt-5.4-nano · High"). */
  detail?: string;
};

type AttributedSession = JourneySessionRow & { columnKey: string };

type RunLiveSnapshot = {
  status: string;
  cancelRequested?: boolean;
  cleanupPending?: boolean;
  sessions: AttributedSession[];
  stream: JourneyRunStreamState;
  summaryTotal: number;
  summaryDone: number;
  /** Attempts that reached a non-succeeded terminal, for the run banner. */
  summarySucceeded: number;
  summaryRateLimited: number;
  summaryFailed: number;
  columns: SwarmRunningColumn[];
  /** Full target columns — needed to mint chatSessionIds for click → stream. */
  targets: SwarmTargetColumn[];
  sessionsPerTarget: number;
  /** Per-attempt outcomes from `journeyRunAttempts` — the authority on how a
   * cell actually went (see `resolveSwarmCellOutcome`). */
  attempts: JourneyRunAttempt[];
};

type RunningSelection = SwarmMatrixSelection & {
  runId: string;
  personaId: string;
};

type CellView = {
  outcome: SwarmMatrixCellOutcome | "queued";
  headline: string;
  verdict?: JourneySessionRow["verdict"];
};

type SessionSlot = {
  runId: string;
  personaId: string;
  personaName: string;
  avatarShape?: number;
  avatarPalette?: number;
  targetKey: string;
  hostId: string;
  sessionIndex: number;
  chatSessionId: string;
  view: CellView;
};

/** Goal text for a cell. `label` is "Persona · Goal" at launch; prefer the
 * dedicated field when present so a name that itself contains " · " stays intact. */
export function swarmRunGoalLabel(
  run: Pick<SwarmLaunchedRun, "label" | "goalLabel">,
): string {
  const dedicated = run.goalLabel?.trim();
  if (dedicated) return dedicated;
  const sep = " · ";
  const index = run.label.indexOf(sep);
  if (index >= 0) {
    const rest = run.label.slice(index + sep.length).trim();
    if (rest) return rest;
  }
  return run.label.trim() || "session";
}

export function swarmRunningTitle(args: {
  allTerminal: boolean;
  succeeded: number;
  rateLimited: number;
  done: number;
  total: number;
  /** This viewer pressed Stop run and the wave has settled. */
  stopped?: boolean;
}): string {
  // Progress count while anything ran; succeeded-count when the wave produced
  // no session — "failed 15 of 15" would count refusals as sessions.
  const shown =
    !args.allTerminal || args.succeeded > 0 ? args.done : args.succeeded;
  const count = args.total > 0 ? ` ${shown} of ${args.total} sessions` : "";
  if (!args.allTerminal) return `Swarm running${count}`;
  if (args.stopped) return `Swarm stopped${count}`;
  if (args.succeeded > 0) return `Swarm finished${count}`;
  if (args.rateLimited > 0) return `Swarm could not run${count}`;
  return `Swarm failed${count}`;
}

export function swarmCellHeadline(args: {
  outcome: CellView["outcome"];
  primary: string;
  goal: string;
}): string {
  const goal = args.goal.trim() || "session";
  if (args.outcome === "queued" || args.outcome === "pending") {
    return `Pending: ${goal}`;
  }
  if (args.outcome === "running") {
    return `Running: ${goal}`;
  }
  if (args.outcome === "succeeded") {
    const checks = args.primary.match(/^(\d+)\/(\d+) pass$/);
    return checks && Number(checks[1]) > 0 && checks[1] === checks[2]
      ? "Run completed: All evaluators passed"
      : `Run completed: ${goal}`;
  }
  if (args.outcome === "rate_limited") {
    return /\d+\/\d+ pass/.test(args.primary)
      ? "Run completed: Goal completion had mixed results"
      : "Execution limited";
  }
  if (args.outcome === "failed") {
    return `Broke: ${goal}`;
  }
  return goal;
}

function avatarState(
  outcome: CellView["outcome"],
): "idle" | "running" | "error" {
  if (outcome === "running" || outcome === "queued") return "running";
  if (outcome === "failed") return "error";
  return "idle";
}

function columnsFromRun(
  run: JourneyRun,
  hostName: (hostId: string) => string | undefined,
): SwarmRunningColumn[] {
  // snapshot.hosts is the fan-out the runner actually uses — prefer it over
  // hostSummaries, which can lag or key oddly while attempts are in flight.
  const snapshotHosts = run.snapshot?.hosts ?? [];
  if (snapshotHosts.length > 0) {
    const modelLabels = snapshotTargetModelLabels(snapshotHosts);
    return snapshotHosts.map((host) => {
      const detail = modelLabels.get(host);
      const key = summaryTargetKey({
        hostId: host.hostId,
        targetId: host.targetId,
      });
      return {
        key,
        hostId: host.hostId,
        label:
          hostName(host.hostId) ??
          host.environmentRef?.name ??
          host.hostName ??
          key.slice(0, 8),
        ...(detail ? { detail } : {}),
      };
    });
  }
  return buildSwarmRunTargets({
    hostSummaries: run.hostSummaries ?? [],
    snapshotHosts: run.snapshot?.hosts,
    hostName,
  }).map((target) => ({
    key: target.key,
    hostId: target.hostId,
    label: target.label,
    ...(target.model ? { detail: target.model } : {}),
  }));
}

function attributeSessions(
  run: JourneyRun,
  sessions: JourneySessionRow[],
  hostName: (hostId: string) => string | undefined,
): {
  columns: SwarmRunningColumn[];
  targets: SwarmTargetColumn[];
  sessions: AttributedSession[];
  sessionsPerTarget: number;
} {
  const sessionsPerTarget = Math.max(1, run.snapshot?.sessionsPerTarget ?? 1);
  const columns = columnsFromRun(run, hostName);
  const targets = buildSwarmRunTargets({
    hostSummaries:
      (run.hostSummaries?.length ?? 0) > 0
        ? run.hostSummaries
        : (run.snapshot?.hosts ?? []).map((host) => ({
            hostId: host.hostId,
            targetId: host.targetId,
          })),
    snapshotHosts: run.snapshot?.hosts,
    hostName,
  });

  if (columns.length === 0) {
    const byHost = new Map<string, string>();
    for (const session of sessions) {
      if (!byHost.has(session.hostId)) {
        byHost.set(
          session.hostId,
          hostName(session.hostId) ?? session.hostId.slice(0, 8),
        );
      }
    }
    const fallbackTargets: SwarmTargetColumn[] = Array.from(
      byHost.entries(),
    ).map(([key, label]) => ({
      key,
      hostId: key,
      label,
      identity: { hostId: key },
    }));
    return {
      columns: fallbackTargets.map((target) => ({
        key: target.key,
        hostId: target.hostId,
        label: target.label,
      })),
      targets: fallbackTargets,
      sessions: sessions.map((session) => ({
        ...session,
        columnKey: session.hostId,
      })),
      sessionsPerTarget,
    };
  }

  return {
    columns,
    targets,
    sessionsPerTarget,
    sessions: sessions.map((session) => {
      const hit = findTargetCellForChatSessionId({
        runId: run._id,
        targets,
        sessionsPerTarget,
        chatSessionId: session.chatSessionId,
      });
      return {
        ...session,
        columnKey: hit?.target.key ?? session.hostId,
      };
    }),
  };
}

function streamMatchesColumn(
  envelope: { hostId: string; targetId?: string },
  columnKey: string,
): boolean {
  if (summaryTargetKey(envelope) === columnKey) return true;
  if (envelope.targetId === columnKey) return true;
  if (envelope.hostId === columnKey) return true;
  return false;
}

function RunLiveBridge({
  runId,
  organizationId,
  streamEnabled,
  hostName,
  onSnapshot,
}: {
  runId: string;
  organizationId?: string;
  streamEnabled: boolean;
  hostName: (hostId: string) => string | undefined;
  onSnapshot: (runId: string, snapshot: RunLiveSnapshot | null) => void;
}) {
  const run = useQuery(
    SWARM_QUERIES.getJourneyRun as any,
    {
      runId,
    } as any,
  ) as JourneyRun | null | undefined;
  const { results: sessionResults } = usePaginatedQuery(
    SWARM_QUERIES.listSessionsByJourneyRun as any,
    { journeyRunId: runId } as any,
    { initialNumItems: Math.max(DEFAULT_PAGE_SIZE, 32) },
  );
  const swarmRunGroupId = run?.swarmRunGroupId;
  // The run tab of a settled wave mounts this bridge too; its stored credit
  // refusals are history and must not reopen the dialog on every visit. A run
  // that settles before the first snapshot is skipped as well; a refused
  // launch still opens the dialog from launchJourneyRun.
  const observedLive = useRef(false);
  useEffect(() => {
    if (run?.status === "running") observedLive.current = true;
    if (!observedLive.current) return;
    for (const attempt of run?.attempts ?? []) {
      notifyMCPJamLimitError({
        runId,
        ...(swarmRunGroupId ? { swarmRunGroupId } : {}),
        organizationId,
        code: attempt.errorCode ?? undefined,
        message: attempt.errorMessage,
        surface: "swarm",
      });
    }
  }, [runId, swarmRunGroupId, organizationId, run?.status, run?.attempts]);
  const runStatus = run?.status ?? "running";
  // Convex supplies the whole matrix's progress over its shared connection.
  // Only the selected trace needs SSE: one stream per row exhausts the
  // browser's HTTP/1.1 connection pool and queues later rows indefinitely.
  const stream = useJourneyRunStream(
    runId,
    streamEnabled && runStatus === "running",
    swarmRunGroupId,
    organizationId,
  );

  useEffect(() => {
    if (run === undefined) return;
    if (run === null) {
      onSnapshot(runId, null);
      return;
    }
    const sessions = (sessionResults ?? []) as JourneySessionRow[];
    const attributed = attributeSessions(run, sessions, hostName);
    const summary = run.summary ?? {
      total: 0,
      succeeded: 0,
      failed: 0,
      rateLimited: 0,
    };
    onSnapshot(runId, {
      status: run.status,
      cancelRequested: run.cancelRequested,
      cleanupPending: run.cleanupPending,
      sessions: attributed.sessions,
      stream,
      summaryTotal: summary.total,
      summaryDone: summary.succeeded + summary.failed + summary.rateLimited,
      summarySucceeded: summary.succeeded,
      summaryRateLimited: summary.rateLimited,
      summaryFailed: summary.failed,
      columns: attributed.columns,
      targets: attributed.targets,
      sessionsPerTarget: attributed.sessionsPerTarget,
      attempts: run.attempts ?? [],
    });
  }, [hostName, onSnapshot, run, runId, sessionResults, stream]);

  return null;
}

/**
 * A session stopped because other requests held the last credits: a wait, not a
 * limit. The row keeps the sentence under the generic account-limit code but
 * not the reason, so this reads what the session card reads, and the banner
 * cannot call a session a usage limit that its own card calls a hold.
 */
function isHeldAttempt(
  attempt: Pick<JourneyRunAttempt, "errorCode">,
  info: ReturnType<typeof humanizeSwarmAttemptError>,
): boolean {
  return isHeldCreditsRefusal(
    attempt.errorCode ?? info.code,
    info.refusalReason,
    info.message,
  );
}

/** A value-comparable key for an attempt's raw execution record. */
function executionFingerprint(execution: unknown): string {
  return execution === undefined ? "" : JSON.stringify(execution);
}

/**
 * Goal result owns the chip fill; the headline describes execution.
 */
export function sessionChipTone(args: {
  outcome: CellView["outcome"];
  verdict?: JourneySessionRow["verdict"];
}): string {
  const goal = args.verdict?.verdict;
  if (goal === "passed") return "border-success/40 bg-success/10";
  if (goal === "failed") return "border-destructive/40 bg-destructive/10";
  if (goal === "inconclusive") return "border-warning/40 bg-warning/10";
  if (
    args.verdict &&
    (args.verdict.grading.state === "queued" ||
      args.verdict.grading.state === "running")
  ) {
    return "border-pending/40 bg-pending/10";
  }
  switch (args.outcome) {
    case "running":
    case "queued":
      return "border-primary/40 bg-primary/5";
    case "rate_limited":
      return "border-warning/40 bg-warning/10";
    case "failed":
      return "border-destructive/40 bg-destructive/10";
    default:
      return "border-border/50 bg-muted/15";
  }
}

export function sessionGoalResultAttr(
  verdict?: JourneySessionRow["verdict"],
): string {
  return verdict?.verdict ?? "unknown";
}

export function slotView(args: {
  liveStatus?: SwarmCellLiveStatus;
  session: JourneySessionRow | null;
  attempt?: SwarmAttemptOutcome | null;
  runStatus: string;
  goal: string;
}): CellView {
  const { liveStatus, session, attempt, runStatus, goal } = args;
  const outcome = resolveSwarmCellOutcome({
    liveStatus,
    session,
    attempt,
    runStatus,
  });

  if (session?.verdict) {
    const verdict = session.verdict;
    const execution = {
      pending: "pending",
      running: "running",
      ran: "succeeded",
      broke: "failed",
      limited: "rate_limited",
      withdrawn: "failed",
    } as const;
    const mapped = execution[verdict.lifecycle];
    return {
      outcome: mapped,
      headline: swarmCellHeadline({
        outcome: mapped,
        primary: mapped,
        goal,
      }),
      verdict,
    };
  }

  if (outcome === "running") {
    return {
      outcome: "running",
      headline: swarmCellHeadline({
        outcome: "running",
        primary: "running",
        goal,
      }),
    };
  }
  if (outcome === "pending" && runStatus === "running") {
    return {
      outcome: "queued",
      headline: swarmCellHeadline({
        outcome: "queued",
        primary: "queued",
        goal,
      }),
    };
  }
  if (outcome === "pending") {
    return {
      outcome: "pending",
      headline: swarmCellHeadline({
        outcome: "pending",
        primary: "…",
        goal,
      }),
    };
  }

  // Execution refusal remains distinct from a measured goal result.
  if (outcome === "rate_limited") {
    return {
      outcome: "rate_limited",
      headline: swarmCellHeadline({
        outcome: "rate_limited",
        primary: "limited",
        goal,
      }),
    };
  }
  if (outcome === "failed" && (session?.messageCount ?? 0) === 0) {
    return {
      outcome: "failed",
      headline: swarmCellHeadline({
        outcome: "failed",
        primary: "failed",
        goal,
      }),
    };
  }

  if (outcome === "failed") {
    return {
      outcome: "failed",
      headline: swarmCellHeadline({
        outcome: "failed",
        primary: "failed",
        goal,
      }),
    };
  }
  return {
    outcome: "succeeded",
    headline: swarmCellHeadline({
      outcome: "succeeded",
      primary: "done",
      goal,
    }),
  };
}

/**
 * One clickable chip per (run, target, sessionIndex) under a persona × client
 * cell. Prefers minted ids from snapshot targets so a click works before the
 * Convex session row lands.
 */
function collectSessionSlots(args: {
  columnKey: string;
  run: SwarmLaunchedRun;
  snap: RunLiveSnapshot;
}): SessionSlot[] {
  const { columnKey, run, snap } = args;
  const target = snap.targets.find((entry) => entry.key === columnKey);
  if (!target) return [];

  const goal = swarmRunGoalLabel(run);
  const slots: SessionSlot[] = [];

  // Attempts are claimed with the SAME id the client mints below, so the
  // chatSessionId join is exact. The target slot is the fallback for an attempt
  // that failed before it could claim one — keyed by target rather than host,
  // or two environments sharing a host would read each other's outcome.
  const attemptByChatSessionId = new Map<string, JourneyRunAttempt>();
  const attemptByTargetSlot = new Map<string, JourneyRunAttempt>();
  for (const attempt of snap.attempts) {
    if (attempt.chatSessionId) {
      attemptByChatSessionId.set(attempt.chatSessionId, attempt);
    }
    attemptByTargetSlot.set(
      `${attemptTargetKey(attempt)}#${attempt.sessionIdx}`,
      attempt,
    );
  }

  for (let index = 0; index < snap.sessionsPerTarget; index++) {
    const chatSessionId = swarmAttemptChatSessionId(
      run.runId,
      target.identity,
      index,
    );
    const direct = snap.stream.cellStatus[swarmCellKey(columnKey, index)] as
      | SwarmCellLiveStatus
      | undefined;
    const fromEnvelope = Object.values(snap.stream.sessions).find(
      (entry) =>
        entry.envelope.sessionIndex === index &&
        streamMatchesColumn(entry.envelope, columnKey),
    );
    const live = direct ?? fromEnvelope?.attemptStatus;
    const session =
      snap.sessions.find(
        (row) =>
          row.chatSessionId === chatSessionId ||
          row.chatSessionId === fromEnvelope?.envelope.chatSessionId,
      ) ?? null;

    const attempt =
      attemptByChatSessionId.get(chatSessionId) ??
      (fromEnvelope?.envelope.chatSessionId
        ? attemptByChatSessionId.get(fromEnvelope.envelope.chatSessionId)
        : undefined) ??
      attemptByTargetSlot.get(`${columnKey}#${index}`) ??
      null;

    slots.push({
      runId: run.runId,
      personaId: run.personaId,
      personaName: run.personaName,
      avatarShape: run.avatarShape,
      avatarPalette: run.avatarPalette,
      targetKey: columnKey,
      hostId: target.hostId,
      sessionIndex: index,
      chatSessionId: fromEnvelope?.envelope.chatSessionId ?? chatSessionId,
      view: slotView({
        liveStatus: live,
        session,
        attempt,
        runStatus: snap.status,
        goal,
      }),
    });
  }

  return slots;
}

function mergeStreams(
  snapshots: Record<string, RunLiveSnapshot>,
): JourneyRunStreamState {
  let stream: JourneyRunStreamState = {
    sessions: {},
    cellStatus: {},
    runComplete: true,
    connected: false,
    error: null,
  };
  for (const snap of Object.values(snapshots)) {
    stream = {
      sessions: { ...stream.sessions, ...snap.stream.sessions },
      cellStatus: { ...stream.cellStatus, ...snap.stream.cellStatus },
      runComplete: stream.runComplete && snap.stream.runComplete,
      connected: stream.connected || snap.stream.connected,
      error: stream.error ?? snap.stream.error,
    };
  }
  return stream;
}

/**
 * How long the finished screen stays up before Findings takes over.
 *
 * BB-161 wants both halves: the step checkmark, 100%, and the per-goal
 * completion lines, AND an automatic trip to Findings. Navigating on the same
 * tick the run finishes would make the first half unobservable.
 */
const COMPLETION_TOAST_DWELL_MS = 1800;

export function NewSwarmRunningStep({
  projectId,
  organizationId,
  runs,
  fallbackColumns,
  environments = [],
  hosts = [],
  chrome = "wizard",
  launchNotice = null,
  launching = false,
  launchRows = [],
  onLeave,
  onOpenSession,
  onRunsComplete,
  swarmRunId,
  mcpTrafficServers,
}: {
  projectId: string;
  organizationId?: string;
  runs: SwarmLaunchedRun[];
  /** The swarm run whose server launch a stop also stops, once the reply names it. */
  swarmRunId?: string | null;
  mcpTrafficServers?: SwarmMcpTrafficServer[];
  /** The launch request is waiting for its answer: nothing can be left yet. */
  launching?: boolean;
  /**
   * One row per planned goal. A row still queued or starting means the launch
   * has goals left to start, so the swarm cannot be complete.
   */
  launchRows?: SwarmLaunchRow[];
  /** Columns from the Describe-step environments — always shown. */
  fallbackColumns: SwarmRunningColumn[];
  /** Used to label columns by client (host) instead of env nickname. */
  environments?: ProjectEnvironmentView[];
  hosts?: ReadonlyArray<{
    hostId: string;
    name: string;
    displayName?: string;
  }>;
  /**
   * `wizard` is the create-flow Running step (title, Open findings, hero,
   * progress). `page` is the same matrix + stream on `/swarms/:id`, where
   * the detail header and live strip already own that chrome.
   */
  chrome?: "wizard" | "page";
  /**
   * What the launch that produced these runs wants said, kept on screen until
   * dismissed. A launch that stopped partway explains itself in a toast, and
   * this screen then shows only the runs that did launch with no trace of the
   * rest.
   */
  launchNotice?: string | null;
  /**
   * Leave the watch surface for the swarm's Findings page. Does not cancel
   * the run — that is "Stop run", a separate, confirmed control.
   */
  onLeave: () => void;
  /**
   * Follow one session's transcript out of the wizard (the live pane's
   * completed-session control). Findings is a different exit — `onLeave`.
   */
  onOpenSession: (sessionId: string) => void;
  /**
   * Fired once, when every launched run has reached a terminal state. The
   * wizard owns the step rail, so this is how the last step gets its
   * checkmark before the automatic trip to Findings.
   */
  onRunsComplete?: () => void;
}) {
  const hostById = useMemo(() => {
    return new Map(hosts.map((host) => [host.hostId, host] as const));
  }, [hosts]);
  const hostName = useMemo(
    () => (hostId: string) => {
      const host = hostById.get(hostId);
      return host ? clientDisplayName(host) : undefined;
    },
    [hostById],
  );

  const clientLabel = useMemo(() => {
    const envById = new Map(
      environments.map((env) => [env.environmentId, env] as const),
    );
    return (key: string, fallback: string) => {
      if (key.startsWith("environment:")) {
        const env = envById.get(key.slice("environment:".length));
        if (env) {
          const host = hostById.get(env.hostId);
          return (
            (host ? clientDisplayName(host) : null) ?? env.name ?? fallback
          );
        }
      }
      return hostName(key) ?? fallback;
    };
  }, [environments, hostById, hostName]);

  const [snapshots, setSnapshots] = useState<Record<string, RunLiveSnapshot>>(
    {},
  );
  const [selection, setSelection] = useState<RunningSelection | null>(null);
  const [launchNoticeDismissed, setLaunchNoticeDismissed] = useState(false);

  const onSnapshot = useMemo(
    () => (runId: string, snapshot: RunLiveSnapshot | null) => {
      setSnapshots((current) => {
        if (!snapshot) {
          if (!(runId in current)) return current;
          const next = { ...current };
          delete next[runId];
          return next;
        }
        const prev = current[runId];
        // RunLiveBridge rebuilds array fields every effect tick; compare the
        // live bits by value so an unchanged tick does not loop setState.
        if (
          prev &&
          prev.status === snapshot.status &&
          prev.cancelRequested === snapshot.cancelRequested &&
          prev.cleanupPending === snapshot.cleanupPending &&
          prev.summaryDone === snapshot.summaryDone &&
          prev.summaryTotal === snapshot.summaryTotal &&
          prev.summarySucceeded === snapshot.summarySucceeded &&
          prev.summaryFailed === snapshot.summaryFailed &&
          prev.summaryRateLimited === snapshot.summaryRateLimited &&
          prev.attempts.length === snapshot.attempts.length &&
          prev.attempts.every((attempt, index) => {
            const next = snapshot.attempts[index];
            return (
              attempt.status === next?.status &&
              attempt.errorCode === next?.errorCode &&
              attempt.errorMessage === next?.errorMessage &&
              attempt.chatSessionId === next?.chatSessionId &&
              // The record lands (and gains attempts) after the status does;
              // compared by value so a fresh query object alone is no change.
              executionFingerprint(attempt.execution) ===
                executionFingerprint(next?.execution)
            );
          }) &&
          prev.sessionsPerTarget === snapshot.sessionsPerTarget &&
          prev.stream === snapshot.stream &&
          prev.columns.length === snapshot.columns.length &&
          prev.columns.every(
            (column, index) =>
              column.key === snapshot.columns[index]?.key &&
              column.hostId === snapshot.columns[index]?.hostId &&
              column.label === snapshot.columns[index]?.label &&
              column.detail === snapshot.columns[index]?.detail,
          ) &&
          prev.targets.length === snapshot.targets.length &&
          prev.targets.every(
            (target, index) => target.key === snapshot.targets[index]?.key,
          ) &&
          prev.sessions.length === snapshot.sessions.length &&
          prev.sessions.every(
            (session, index) =>
              session.chatSessionId ===
                snapshot.sessions[index]?.chatSessionId &&
              session.status === snapshot.sessions[index]?.status &&
              session.messageCount === snapshot.sessions[index]?.messageCount &&
              JSON.stringify(session.verdict) ===
                JSON.stringify(snapshot.sessions[index]?.verdict) &&
              JSON.stringify(session.observations) ===
                JSON.stringify(snapshot.sessions[index]?.observations) &&
              session.criteria?.status ===
                snapshot.sessions[index]?.criteria?.status,
          )
        ) {
          return current;
        }
        return { ...current, [runId]: snapshot };
      });
    },
    [],
  );

  // Goals are still being started: by this page's request, or by the server
  // launch it handed them to, whose rows are still queued or starting.
  const startingGoals =
    launching ||
    launchRows.some(
      (row) =>
        !row.runId && (row.status === "queued" || row.status === "starting"),
    );

  // Keep the selected columns until every planned goal has a run. After startup,
  // snapshots own the columns unless a goal could not launch at all.
  const columns = useMemo((): SwarmRunningColumn[] => {
    const seen = new Map<string, SwarmRunningColumn>();
    const addColumn = (column: SwarmRunningColumn) => {
      seen.set(column.key, {
        ...column,
        label: clientLabel(column.key, column.label),
      });
    };
    const snapList = Object.values(snapshots);
    if (
      snapList.length === 0 || startingGoals ||
      launchRows.some((row) => !row.runId)
    ) {
      for (const column of fallbackColumns) {
        addColumn(column);
      }
    }
    for (const snap of snapList) {
      for (const column of snap.columns) {
        addColumn(column);
      }
    }
    return Array.from(seen.values());
  }, [clientLabel, fallbackColumns, snapshots, startingGoals, launchRows]);

  const missingPlannedClients = useMemo(() => {
    const snapList = Object.values(snapshots);
    if (startingGoals || snapList.length === 0 || fallbackColumns.length === 0) return [];
    const onRuns = new Set(
      snapList.flatMap((snap) => snap.columns.map((column) => column.key)),
    );
    return fallbackColumns.filter((column) => !onRuns.has(column.key));
  }, [fallbackColumns, snapshots, startingGoals]);

  const { done, total, allTerminal, succeeded, rateLimited, failed } =
    useMemo(() => {
      let doneCount = 0;
      let totalCount = 0;
      let succeededCount = 0;
      let rateLimitedCount = 0;
      let failedCount = 0;
      let terminal = runs.length > 0 && !startingGoals;
      for (const run of runs) {
        const snap = snapshots[run.runId];
        if (!snap) {
          terminal = false;
          continue;
        }
        doneCount += snap.summaryDone;
        totalCount += snap.summaryTotal;
        succeededCount += snap.summarySucceeded;
        rateLimitedCount += snap.summaryRateLimited;
        failedCount += snap.summaryFailed;
        if (snap.status === "running" || snap.status === "pending") {
          terminal = false;
        }
      }
      return {
        done: doneCount,
        total: totalCount,
        allTerminal: terminal,
        succeeded: succeededCount,
        rateLimited: rateLimitedCount,
        failed: failedCount,
      };
    }, [runs, snapshots, startingGoals]);

  // A launched run with no snapshot yet has not reported a status, so it is
  // treated as still running — the stop must reach it.
  const runningRunIds = useMemo(
    () =>
      runs
        .filter((run) => {
          if (snapshots[run.runId]?.cancelRequested) return false;
          const status = snapshots[run.runId]?.status;
          return (
            status === undefined || status === "running" || status === "pending"
          );
        })
        .map((run) => run.runId),
    [runs, snapshots],
  );
  const {
    stop: stopRun,
    busy: stopBusy,
    stoppedRunIds,
  } = useStopSwarmRun(
    runningRunIds,
    swarmRunId ? { projectId, swarmRunId } : null,
  );
  /**
   * Set on confirm, before the cancel resolves. Convex can deliver the
   * now-terminal run rows ahead of the mutation's own result, so waiting for
   * `stoppedHere` would let "Swarm complete!" fire for a run the viewer
   * just stopped.
   */
  const cleanupPending = Object.values(snapshots).some(
    (run) => run?.cleanupPending,
  );
  const cancellationRequested =
    runs.some((run) => stoppedRunIds.includes(run.runId)) ||
    Object.values(snapshots).some((run) => run?.cancelRequested);
  const uncanceledSnapshots = Object.entries(snapshots).filter(
    ([runId, run]) => !run.cancelRequested && !stoppedRunIds.includes(runId),
  );
  const uncanceledTotals = uncanceledSnapshots.reduce(
    (totals, [, run]) => ({
      succeeded: totals.succeeded + run.summarySucceeded,
      failed: totals.failed + run.summaryFailed,
      rateLimited: totals.rateLimited + run.summaryRateLimited,
      total: totals.total + run.summaryTotal,
    }),
    { succeeded: 0, failed: 0, rateLimited: 0, total: 0 },
  );
  const uncanceledIssues = uncanceledSnapshots.some(([, run]) =>
    ["failed", "partial", "rate_limited", "stale"].includes(run.status),
  );
  const stopRequestedRef = useRef(false);

  // Read through a ref so the effect below depends on `allTerminal` alone:
  // re-running it because a callback's identity changed would clear the
  // pending timer and strand the viewer on a finished run.
  const callbacksRef = useRef({ onLeave, onRunsComplete });
  useEffect(() => {
    callbacksRef.current = { onLeave, onRunsComplete };
  }, [onLeave, onRunsComplete]);

  /**
   * Announce the finish, then hand the viewer to Findings (BB-161).
   *
   * Only the announcement is ref-guarded. The trip is scheduled on every
   * terminal setup, because a wave that settles, blips off terminal, and
   * settles again replays this effect: the cleanup cancels the pending trip,
   * and a setup that skipped rescheduling would strand the viewer on a
   * finished run. That cleanup is also what keeps an unmounted wizard from
   * navigating out from under whatever replaced it.
   */
  const completionAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!allTerminal) return;
    invalidateSwarmSponsorshipAllowance();
    // The run-detail page owns this surface as a real tab. Auto-leaving
    // would bounce a finished wave off `?tab=run` the moment the snapshots
    // land.
    if (chrome === "page") return;
    if (!completionAnnouncedRef.current) {
      completionAnnouncedRef.current = true;
      callbacksRef.current.onRunsComplete?.();
      // A stopped wave already said so ("Run stopped"); calling it complete
      // would contradict the viewer's own action.
      if (!stopRequestedRef.current && !cancellationRequested)
        toast.success("Swarm complete!");
    }
    const timer = window.setTimeout(() => {
      callbacksRef.current.onLeave();
    }, COMPLETION_TOAST_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [allTerminal, chrome, cancellationRequested]);

  /** Every terminal failure cause, including limits alongside other failures. */
  const runFailure = useMemo(() => {
    // This banner summarizes waves without a successful attempt. Failed
    // attempts may still have recorded conversations and executed tools.
    // A wave this viewer stopped reads as failed attempts, but nothing broke.
    if (
      !allTerminal ||
      uncanceledSnapshots.some(([, run]) => run.summarySucceeded > 0) ||
      !uncanceledSnapshots.some(
        ([, run]) => run.summaryFailed + run.summaryRateLimited > 0,
      )
    ) {
      return null;
    }
    const groups = new Map<
      string,
      {
        kind: string;
        code: string | null | undefined;
        info: ReturnType<typeof humanizeSwarmAttemptError>;
        summary: string;
        count: number;
      }
    >();
    for (const [, snap] of uncanceledSnapshots) {
      for (const attempt of snap.attempts) {
        if (attempt.status !== "rate_limited" && attempt.status !== "failed") {
          continue;
        }
        if (!attempt.errorMessage && !attempt.errorCode) continue;
        // The sponsored callout owns these. Dropped before grouping because a
        // sponsored stop can read the same sentence as an ordinary failure,
        // and a merged group would carry only one of their codes.
        if (
          attempt.status === "failed" &&
          isSponsoredStopCode(attempt.errorCode)
        )
          continue;
        const info = humanizeSwarmAttemptError(
          attempt.errorMessage,
          attempt.errorCode,
        );
        const error = describeSwarmAttemptFailure(
          attempt.errorMessage,
          attempt.errorCode,
          providerLabelForModelId(undefined),
        );
        const summary =
          info.code === "mcp_queue_wait_exhausted" ? info.message : error.oneLine;
        // Keyed by what the banner prints, so two codes that read the same
        // sentence count as one line.
        const key = JSON.stringify([attempt.status, summary]);
        const group = groups.get(key);
        if (group) group.count++;
        else
          groups.set(key, {
            kind: attempt.status,
            code: attempt.errorCode,
            info,
            summary,
            count: 1,
          });
      }
    }
    const causes = [...groups.values()];
    if (!causes.length) return null;
    const severe = causes.find(
      (cause) => cause.kind !== "rate_limited" && !cause.info.rerunnable,
    );
    return { ...(severe ?? causes[0]), causes };
  }, [allTerminal, failed, rateLimited, snapshots, stoppedRunIds, succeeded]);

  const progress = total > 0 ? Math.min(1, done / total) : allTerminal ? 1 : 0;

  const mergedStream = useMemo(() => mergeStreams(snapshots), [snapshots]);

  const selectedConvex = useMemo(() => {
    if (!selection) return null;
    const snap = snapshots[selection.runId];
    return (
      snap?.sessions.find(
        (session) => session.chatSessionId === selection.chatSessionId,
      ) ?? null
    );
  }, [selection, snapshots]);

  // The pane resolves its own outcome, so it needs the attempt row for the same
  // reason the chip does: the chat-session lifecycle can complete while the
  // attempt holds a refusal. Same join order as the cells.
  const selectedAttempt = useMemo(() => {
    if (!selection) return null;
    const snap = snapshots[selection.runId];
    if (!snap) return null;
    return findAttemptForSelection(snap.attempts, selection);
  }, [selection, snapshots]);

  // Three of twelve sessions can be throttled while the swarm keeps working.
  // The chips go amber, but nobody finds the reason by clicking each one, and
  // the run banner below only speaks when NO session ran at all.
  const providerRateLimit = useMemo(() => {
    let count = 0;
    const labels = new Set<string>();
    for (const [, snap] of uncanceledSnapshots) {
      for (const attempt of snap.attempts) {
        if (attempt.status !== "rate_limited") continue;
        const info = humanizeSwarmAttemptError(
          attempt.errorMessage,
          attempt.errorCode,
        );
        // The code comes off the attempt, not the humanized info: that only
        // carries a code through for the codes it words itself, so the
        // whole-run `spend_cap_exceeded` finalize reaches here carrying none.
        // A busy reservation is MCPJam's own wait: the model was never called,
        // so no provider throttled anything.
        if (
          isAccountLimit(info.message, attempt.errorCode ?? info.code) ||
          isHeldAttempt(attempt, info) ||
          isBusyReservationRefusal(attempt.errorCode ?? info.code, info.message)
        ) {
          continue;
        }
        count += 1;
        // "The host's configured provider", per the ticket — joined on the
        // attempt's own chatSessionId. Two environments can share a host and
        // pin different models, so matching on hostId would let the banner name
        // a provider that throttled nothing. An attempt we cannot tie to a
        // session row has no model we can trust, and falls back to the generic
        // label rather than a guess.
        const session = attempt.chatSessionId
          ? snap.sessions.find(
              (row) => row.chatSessionId === attempt.chatSessionId,
            )
          : undefined;
        labels.add(providerLabelForModelId(session?.modelId));
      }
    }
    if (count === 0) return null;
    // Two providers throttling in the same run name neither: the banner would
    // otherwise blame whichever attempt was read first for both.
    const [only] = labels;
    return { count, label: labels.size === 1 ? (only ?? null) : null };
  }, [snapshots, stoppedRunIds]);

  // The other half of that split: sessions MCPJam's own account limit stopped.
  // Skipping them above is right — no provider throttled anything — but on a
  // run where other sessions succeeded, the run banner stays silent too, and
  // the amber chips would be left unexplained.
  //
  // Counted in the same pass: the sessions stopped while other requests held
  // the last credits. Not a limit and not an empty wallet, so they are kept out
  // of the account-limit count and worded as what the session card says: a wait.
  const { accountLimit, heldCredits } = useMemo(() => {
    let count = 0;
    let message: string | null = null;
    let exhausted = 0;
    let held = 0;
    for (const [, snap] of uncanceledSnapshots) {
      for (const attempt of snap.attempts) {
        if (attempt.status !== "rate_limited" && attempt.status !== "failed")
          continue;
        // A sponsored conversation the platform could not pay for is not an
        // organization limit; it has its own callout below.
        if (
          attempt.status === "failed" &&
          isSponsoredStopCode(attempt.errorCode)
        )
          continue;
        const info = humanizeSwarmAttemptError(
          attempt.errorMessage,
          attempt.errorCode,
        );
        // A hold is not a limit: it has its own callout below.
        if (isHeldAttempt(attempt, info)) {
          held += 1;
          continue;
        }
        if (!isAccountLimit(info.message, attempt.errorCode ?? info.code)) {
          continue;
        }
        count += 1;
        const code = attempt.errorCode ?? info.code;
        if (
          isCreditExhaustion({
            code,
            refusalReason: info.refusalReason,
            message: attempt.errorMessage,
          }) &&
          !["wallet_locked", "budget_reached", "admission_invalid"].includes(
            info.refusalReason ?? "",
          )
        )
          exhausted += 1;
        // The whole-run finalize writes a code and no message; any sibling
        // that stored the backend's sentence says it better.
        if (!message && attempt.errorMessage) message = info.message;
      }
    }
    return {
      accountLimit: count === 0 ? null : { count, message, exhausted },
      heldCredits: held === 0 ? null : { count: held },
    };
  }, [snapshots, stoppedRunIds]);

  // Sponsored conversations that ended because MCPJam's platform could not pay
  // for them. Kept apart from the account limit above: nothing here is lifted
  // with credits, so the callout offers no purchase.
  //
  // Capacity is transient and a rejection is not (a token, a model that is no
  // longer included, a membership), so they are counted apart and a rejection
  // says what the backend recorded rather than promising it will pass.
  const sponsoredStop = useMemo(() => {
    let capacity = 0;
    let rejected = 0;
    // Each distinct recorded reason once, in the order the attempts were read.
    // Rejections in one run can have different causes, and what one reason says
    // of a conversation (it was not charged) is not true of another (whether it
    // was charged is not known), so no single reason may speak for all of them.
    const rejectedMessages: string[] = [];
    for (const snap of Object.values(snapshots)) {
      for (const attempt of snap.attempts) {
        if (
          attempt.status !== "failed" ||
          !isSponsoredStopCode(attempt.errorCode)
        )
          continue;
        if (attempt.errorCode === "platform_capacity") {
          capacity += 1;
        } else {
          rejected += 1;
          const message = attempt.errorMessage?.trim();
          if (message && !rejectedMessages.includes(message)) {
            rejectedMessages.push(message);
          }
        }
      }
    }
    const count = capacity + rejected;
    return count === 0 ? null : { count, capacity, rejected, rejectedMessages };
  }, [snapshots]);

  // The account-limit and held-credits callouts own their causes — count,
  // breakdown and the top-up links — so the grouped banner states every OTHER
  // cause, once. A run whose only cause is one of them shows its callout alone.
  const bannerFailure = useMemo(() => {
    if (!runFailure) return null;
    const causes = runFailure.causes.filter((cause) => {
      const code = cause.code ?? cause.info.code;
      if (
        heldCredits &&
        isHeldCreditsRefusal(code, cause.info.refusalReason, cause.info.message)
      )
        return false;
      return !(accountLimit && isAccountLimit(cause.info.message, code));
    });
    if (!causes.length) return null;
    const lead =
      causes.find(
        (cause) => cause.kind !== "rate_limited" && !cause.info.rerunnable,
      ) ?? causes[0];
    return { ...lead, causes };
  }, [accountLimit, heldCredits, runFailure]);

  const selectedRunStatus = selection
    ? (snapshots[selection.runId]?.status ?? "running")
    : "running";

  const fallbackTrace = useMemo(
    () =>
      selection
        ? liveSessionTrace(mergedStream.sessions[selection.chatSessionId])
        : null,
    [mergedStream.sessions, selection],
  );

  const launchNoticeVisible = launchNotice !== null && !launchNoticeDismissed;
  const runById = new Map(runs.map((run) => [run.runId, run]));
  const matrixRows = launchRows.length > 0
    ? launchRows.map((planned) => ({
        key: planned.key,
        run: planned.runId ? runById.get(planned.runId) : undefined,
        planned,
      }))
    : runs.map((run) => ({ key: run.runId, run, planned: undefined }));
  const showIntro =
    chrome === "wizard" ||
    launchNoticeVisible ||
    missingPlannedClients.length > 0 ||
    providerRateLimit !== null ||
    accountLimit !== null ||
    sponsoredStop !== null ||
    heldCredits !== null ||
    runFailure !== null;

  return (
    <div
      className="flex h-full min-h-0 w-full"
      data-testid="new-swarm-running-step"
    >
      {runs.map((run) => (
        <RunLiveBridge
          key={run.runId}
          runId={run.runId}
          organizationId={organizationId}
          streamEnabled={selection?.runId === run.runId}
          hostName={hostName}
          onSnapshot={onSnapshot}
        />
      ))}

      <div
        className={
          chrome === "page"
            ? "flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-4 sm:px-8"
            : "flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-6 sm:px-8"
        }
      >
        {showIntro ? (
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              {chrome === "wizard" ? (
                <div className="flex items-start gap-2">
                  <h2
                    className="mb-0 min-w-0 flex-1 text-2xl font-medium tracking-[-0.02em] text-card-foreground"
                    data-testid="new-swarm-running-title"
                  >
                    {startingGoals
                      ? "Starting swarm"
                      : cleanupPending
                        ? "Stop requested"
                        : swarmRunningTitle({
                          allTerminal,
                          succeeded,
                          rateLimited,
                          done,
                          total,
                          stopped:
                            (cancellationRequested && !uncanceledIssues) ||
                            (allTerminal && accountLimit !== null),
                        })}
                  </h2>
                  <div className="flex shrink-0 items-center gap-2">
                    {/* While goals are still starting a stop also stops the
                        launch, so it starts no more. Not before the reply:
                        there is nothing to stop yet. */}
                    {allTerminal || launching ? null : (
                      <StopSwarmRunButton
                        // A launch still starting goals can be stopped with
                        // no run running.
                        runningCount={
                          runningRunIds.length ||
                          (startingGoals && swarmRunId ? 1 : 0)
                        }
                        busy={stopBusy}
                        onConfirm={() => {
                          stopRequestedRef.current = true;
                          void stopRun().then((outcome) => {
                            // Nothing stopped: a wave that later finishes on
                            // its own should still say so.
                            if (outcome === "refused") {
                              stopRequestedRef.current = false;
                            }
                          });
                        }}
                        testIdPrefix="new-swarm-running"
                      />
                    )}
                    <Button
                      type="button"
                      size="sm"
                      className="shrink-0"
                      data-testid="new-swarm-running-open-findings"
                      disabled={launching}
                      onClick={onLeave}
                    >
                      Open findings
                    </Button>
                  </div>
                </div>
              ) : null}
              {launchNoticeVisible ? (
                <div
                  className="flex items-start gap-2 rounded-md border border-warning bg-warning/20 px-3 py-2 text-sm text-warning-foreground"
                  data-testid="new-swarm-running-launch-notice"
                  role="status"
                >
                  <p className="min-w-0 flex-1">{launchNotice}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    onClick={() => setLaunchNoticeDismissed(true)}
                  >
                    Dismiss
                  </Button>
                </div>
              ) : null}
              <SwarmMcpTrafficNotice servers={mcpTrafficServers} active={!allTerminal} />
              {missingPlannedClients.length > 0 ? (
                <p
                  className="text-sm text-amber-700 dark:text-amber-300"
                  data-testid="new-swarm-running-missing-clients"
                  role="status"
                >
                  Selected at Describe but not on these runs:{" "}
                  {missingPlannedClients
                    .map((column) => clientLabel(column.key, column.label))
                    .join(" · ")}
                  . These runs launched without that environment. Leave and
                  launch the swarm again to include it.
                </p>
              ) : null}
              {providerRateLimit ? (
                <div
                  className="rounded-md border border-warning bg-warning/20 px-3 py-2 text-sm text-warning-foreground"
                  data-testid="new-swarm-running-rate-limit"
                  role="status"
                >
                  <p className="font-medium">
                    {providerRateLimit.label
                      ? `${providerRateLimit.label} rate-limited this key.`
                      : "Your providers rate-limited these keys."}
                  </p>
                  <p className="mt-0.5">
                    {providerRateLimit.count === 1
                      ? "1 session stopped."
                      : `${providerRateLimit.count} sessions stopped.`}{" "}
                    Retry again later or switch models.
                  </p>
                </div>
              ) : null}
              {sponsoredStop ? (
                <div
                  className="rounded-md border border-warning bg-warning/20 px-3 py-2 text-sm text-warning-foreground"
                  data-testid="new-swarm-running-sponsored-stop"
                  role="status"
                >
                  <p className="font-medium">
                    {sponsoredStop.count === 1
                      ? "1 sponsored conversation stopped."
                      : `${sponsoredStop.count} sponsored conversations stopped.`}
                  </p>
                  {sponsoredStop.capacity > 0 ? (
                    <p className="mt-0.5">
                      MCPJam&apos;s sponsored capacity was unavailable, so{" "}
                      {sponsoredStop.rejected > 0
                        ? `${sponsoredStop.capacity} of them`
                        : sponsoredStop.capacity === 1
                          ? "it"
                          : "they"}{" "}
                      ended before finishing. Completed results are saved and
                      nothing was moved to your organization&apos;s credits. Run{" "}
                      {sponsoredStop.capacity === 1 ? "it" : "them"} again
                      later.
                    </p>
                  ) : null}
                  {sponsoredStop.rejected > 0 ? (
                    sponsoredStop.rejectedMessages.length > 0 ? (
                      sponsoredStop.rejectedMessages.map((message) => (
                        <p key={message} className="mt-0.5">
                          {message}
                        </p>
                      ))
                    ) : (
                      <p className="mt-0.5">
                        {sponsoredStop.rejected === 1
                          ? "MCPJam could not confirm this conversation as sponsored, so it ended before finishing. Completed results are saved."
                          : "MCPJam could not confirm these conversations as sponsored, so they ended before finishing. Completed results are saved."}
                      </p>
                    )
                  ) : null}
                </div>
              ) : null}
              {heldCredits ? (
                <div
                  className="rounded-md border border-warning bg-warning/20 px-3 py-2 text-sm text-warning-foreground"
                  data-testid="new-swarm-running-held-credits"
                  role="status"
                >
                  <p className="font-medium">Credits temporarily held.</p>
                  <p className="mt-0.5">
                    {heldCredits.count === 1
                      ? "1 session stopped"
                      : `${heldCredits.count} sessions stopped`}{" "}
                    while other requests from your organization held the
                    remaining credits. Nothing needs buying; run{" "}
                    {heldCredits.count === 1 ? "it" : "them"} again once your
                    other sessions have finished.
                  </p>
                </div>
              ) : null}
              {/* Account limits remain visible even when another cause failed. */}
              {accountLimit ? (
                <div
                  className="rounded-md border border-warning bg-warning/20 px-3 py-2 text-sm text-warning-foreground"
                  data-testid="new-swarm-running-account-limit"
                  role="status"
                >
                  <p className="font-medium">
                    {accountLimit.exhausted > 0 && allTerminal
                      ? `Stopped after ${uncanceledTotals.succeeded} of ${uncanceledTotals.total} sessions because you do not have enough credits to complete this run. Add credits and run it again.`
                      : "Sessions stopped at an organization usage limit."}
                  </p>
                  <p className="mt-0.5">
                    {`${uncanceledTotals.succeeded} completed, ${Math.max(
                      0,
                      uncanceledTotals.failed +
                        uncanceledTotals.rateLimited -
                        accountLimit.count -
                        (heldCredits?.count ?? 0) -
                        (providerRateLimit?.count ?? 0),
                    )} failed, ${
                      accountLimit.count
                    } stopped at an organization usage limit${
                      providerRateLimit
                        ? `, ${providerRateLimit.count} stopped at a provider limit`
                        : ""
                    }${heldCredits ? `, ${heldCredits.count} held` : ""}.`}
                  </p>
                  <p className="mt-0.5">
                    {accountLimit.exhausted > 0
                      ? SWARM_INSUFFICIENT_CREDITS_COPY
                      : (accountLimit.message ??
                        "Review your organization's usage limits before retrying.")}
                  </p>
                  {accountLimit.exhausted === 0 &&
                    accountLimit.message &&
                    /spend\s*budget|spend(?:ing)?\s*(?:cap|limit)/i.test(accountLimit.message) && (
                      <div className="mt-2">
                        <SurfaceLimitNotice
                          refusal={buildSpendBudgetRefusal({
                            summary: accountLimit.message,
                          })}
                          activity="swarms"
                          organizationId={organizationId}
                        />
                      </div>
                    )}
                  {accountLimit.exhausted > 0 && (
                    <div className="mt-2">
                      <SurfaceLimitNotice
                        refusal={
                          accountLimit.message &&
                          /auto[- ]?reload|declined/i.test(accountLimit.message)
                            ? buildAutoTopupDeclinedRefusal()
                            : {
                                version: 2,
                                code: "INSUFFICIENT_CREDITS",
                                category: "credits",
                                title: "Out of MCPJam credits",
                                summary: `${uncanceledTotals.succeeded} of ${uncanceledTotals.total} sessions finished and were saved. The other ${accountLimit.count} stopped because your organization ran out of MCPJam credits.`,
                                ...(uncanceledTotals.total -
                                  uncanceledTotals.succeeded ===
                                accountLimit.count
                                  ? {
                                      facts: {
                                        used: uncanceledTotals.succeeded,
                                        cap: uncanceledTotals.total,
                                        unit: "sessions",
                                      },
                                    }
                                  : {}),
                                recovery: {
                                  version: 2,
                                  actor: "owner_or_admin",
                                  primaryAction: "upgrade_plan",
                                  secondaryAction: "buy_credits",
                                },
                              }
                        }
                        activity="swarms"
                        organizationId={organizationId}
                      />
                    </div>
                  )}
                  {accountLimit.exhausted > 0 && (
                    <p className="mt-0.5">
                      Completed results are saved. Buying credits does not
                      automatically restart this run.
                    </p>
                  )}
                  {accountLimit.exhausted > 0 && (
                    <Button
                      variant="link"
                      onClick={() =>
                        notifyMCPJamLimitError({
                          code: "org_rate_limit",
                          organizationId,
                          surface: "swarm",
                          userInitiated: true,
                        })
                      }
                    >
                      View credit options
                    </Button>
                  )}
                </div>
              ) : null}

              {bannerFailure ? (
                <div
                  className={cn(
                    "rounded-md border px-3 py-2 text-sm",
                    // Calm (amber) for the two outcomes whose fix is "do it
                    // again": a provider refusal, and an authorization handshake
                    // that needs re-running. Destructive red stays for failures
                    // the user has to go and repair — an expired sign-in in front
                    // of an XAA-protected server is not an incident.
                    bannerFailure.kind === "rate_limited" ||
                      bannerFailure.info.rerunnable
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                      : "border-destructive/40 bg-destructive/10 text-destructive",
                  )}
                  data-testid="new-swarm-running-failure"
                  role="status"
                >
                  <p className="font-medium">
                    {bannerFailure.kind !== "rate_limited" &&
                    bannerFailure.info.rerunnable
                      ? "This run's authorization needs re-running."
                      : "No sessions completed successfully."}
                  </p>
                  {bannerFailure.causes.map((cause, index) => (
                    <p className="mt-0.5" key={index}>
                      {cause.count} {cause.count === 1 ? "session" : "sessions"}
                      : {cause.summary}
                    </p>
                  ))}
                  {bannerFailure.causes.some((cause) => cause.info.canTopUp) ? (
                    <p className="mt-0.5 text-[13px] opacity-90">
                      View your credit options to continue testing. Your own API
                      key does not cover Swarm generation.
                    </p>
                  ) : null}
                </div>
              ) : null}
              {chrome === "wizard" ? (
                <>
                  <SwarmRunningHero
                    stopped={
                      allTerminal &&
                      (cancellationRequested || accountLimit !== null)
                    }
                    className={cn(
                      "pt-3",
                      allTerminal ? "justify-end" : "justify-start",
                    )}
                  />
                  <div className="flex items-center gap-3">
                    {startingGoals ? (
                      <p role="status" className="text-sm text-muted-foreground">
                        {runs.length} of {launchRows.length} goals started
                      </p>
                    ) : (
                      <>
                        <div
                          className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
                          role="progressbar"
                          aria-valuenow={Math.round(progress * 100)}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          data-testid="new-swarm-running-progress"
                        >
                          <div
                            className="h-full rounded-full bg-primary transition-[width] duration-500"
                            style={{ width: `${Math.round(progress * 100)}%` }}
                          />
                        </div>
                        <span className="shrink-0 text-xs text-foreground">
                          {`${Math.round(progress * 100)}%`}
                        </span>
                      </>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {columns.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Waiting for client targets from the launched runs…
          </p>
        ) : (
          <div
            className="overflow-x-auto rounded-xl border border-border/50"
            data-testid="new-swarm-running-matrix"
          >
            <table className="w-full min-w-[28rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-border/40">
                  {columns.map((column) => (
                    <th
                      key={column.key}
                      className="min-w-[7.5rem] px-2 py-2.5 text-center text-xs font-medium text-muted-foreground"
                    >
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <JourneyHostLogoMark
                          label={
                            (column.hostId
                              ? hostById.get(column.hostId)?.name
                              : undefined) ?? column.label
                          }
                        />
                        <span className="flex min-w-0 flex-col items-start leading-tight">
                          <span className="truncate">{column.label}</span>
                          {column.detail ? (
                            <span
                              className="truncate text-[11px] font-normal text-muted-foreground/80"
                              data-testid="new-swarm-running-column-model"
                            >
                              {column.detail}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrixRows.map(({ key, run, planned }) => {
                  if (!run) return planned ? (
                    <SwarmPendingLaunchRows key={key} rows={[planned]} columns={columns} />
                  ) : null;
                  const snap = snapshots[run.runId];
                  const goal = swarmRunGoalLabel(run);

                  return (
                    <tr
                      key={key}
                      className="border-b border-border/30 last:border-0"
                      data-testid="new-swarm-running-persona-row"
                    >
                      {columns.map((column) => {
                        const slots = snap
                          ? collectSessionSlots({
                              columnKey: column.key,
                              run,
                              snap,
                            })
                          : [];

                        return (
                          <td
                            key={column.key}
                            className="min-w-[7.5rem] px-2 py-2 align-middle"
                            data-testid="new-swarm-running-cell"
                          >
                            {slots.length === 0 ? (
                              <div
                                data-outcome="queued"
                                aria-label={`Watch ${run.personaName} on ${column.label} session 1`}
                                className={cn(
                                  "flex items-center gap-1 rounded-lg border px-2.5 py-2",
                                  sessionChipTone({ outcome: "queued" }),
                                )}
                              >
                                <PersonaPixelAvatar
                                  seed={run.personaId}
                                  shapeIndex={run.avatarShape}
                                  paletteIndex={run.avatarPalette}
                                  size="sm"
                                  state="running"
                                />
                                <p className="min-w-0 flex-1 text-xs font-semibold leading-tight text-foreground">
                                  {swarmCellHeadline({
                                    outcome: "queued",
                                    primary: "queued",
                                    goal,
                                  })}
                                </p>
                              </div>
                            ) : (
                              <div className="flex flex-col gap-1">
                                {slots.map((slot) => {
                                  const selected =
                                    selection?.chatSessionId ===
                                    slot.chatSessionId;
                                  const goalFailure =
                                    slot.view.verdict?.verdict === "failed"
                                      ? "Goal failed"
                                      : null;
                                  return (
                                    <button
                                      key={slot.chatSessionId}
                                      type="button"
                                      data-testid="new-swarm-running-session"
                                      data-outcome={slot.view.outcome}
                                      data-goal-result={sessionGoalResultAttr(
                                        slot.view.verdict,
                                      )}
                                      aria-pressed={selected}
                                      aria-label={`Watch ${
                                        run.personaName
                                      } on ${column.label} session ${
                                        slot.sessionIndex + 1
                                      }${goalFailure ? `. ${goalFailure}` : ""}`}
                                      onClick={() =>
                                        setSelection({
                                          runId: slot.runId,
                                          personaId: run.personaId,
                                          targetKey: slot.targetKey,
                                          hostId: slot.hostId,
                                          sessionIndex: slot.sessionIndex,
                                          chatSessionId: slot.chatSessionId,
                                        })
                                      }
                                      className={cn(
                                        "flex items-center gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors",
                                        "hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                        sessionChipTone({
                                          outcome: slot.view.outcome,
                                          verdict: slot.view.verdict,
                                        }),
                                        selected &&
                                          "ring-2 ring-primary ring-offset-1 ring-offset-background",
                                      )}
                                    >
                                      <PersonaPixelAvatar
                                        seed={slot.personaId}
                                        shapeIndex={slot.avatarShape}
                                        paletteIndex={slot.avatarPalette}
                                        size="sm"
                                        state={avatarState(slot.view.outcome)}
                                      />
                                      <p className="min-w-0 flex-1 text-xs font-semibold leading-tight text-foreground">
                                        {slot.view.headline}
                                        {goalFailure && (
                                          <span className="block font-normal">
                                            {goalFailure}
                                          </span>
                                        )}
                                      </p>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* main reworded the "Click a session…" hint and added a finding
            banner here; this branch removed both from the footer — the banner
            moved to the top as `FirstFindingPing` (same test ids, so keeping
            main's copy would render it twice). */}
      </div>

      <aside
        className="flex w-[min(32rem,44%)] shrink-0 flex-col border-l border-border/50 bg-muted/10 p-3 sm:p-4"
        data-testid="new-swarm-running-stream"
      >
        <SwarmLiveStreamPane
          selection={selection}
          stream={
            (selection ? snapshots[selection.runId]?.stream : undefined) ??
            mergedStream
          }
          convexSession={selectedConvex}
          attempt={selectedAttempt}
          fallbackTrace={fallbackTrace}
          runStatus={selectedRunStatus}
          // The session, not just "somewhere else". This used to hand the pane
          // `onLeave`, which threw away the session it was called with and left
          // the viewer on the flat Sessions list hunting for the transcript
          // they had been watching a moment earlier.
          onOpenCompleted={(session) => {
            if (!launching) onOpenSession(session.id);
          }}
          fillHeight
        />
      </aside>
    </div>
  );
}
