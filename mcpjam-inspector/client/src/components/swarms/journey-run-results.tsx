import { swarmVerdictLabel } from "@mcpjam/sdk/contract";
import { TranscriptEmptyState } from "@/components/chat-v2/transcript-empty-state";
import type { SwarmSessionVerdict } from "@mcpjam/sdk/contract";
import { useEffect, useMemo, useState } from "react";
import { useConvexAuth } from "convex/react";
import {
  useHostSnapshotForHost,
  useHostSnapshotForSession,
} from "@/hooks/use-host-snapshot";
import { modelDefinitionForId } from "@/lib/model-definition-for-id";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  swarmAttemptChatSessionId,
  type JourneySessionRow,
  type SessionGoalScore,
} from "@/lib/swarm-api";
import { TraceViewer } from "@/components/evals/trace-viewer";
import { sessionStatusPresentation } from "./swarm-verdict-presentation";
import {
  TraceViewModeTabs,
  type TraceViewMode,
} from "@/components/evals/trace-view-mode-tabs";
import type { TraceEnvelope } from "@/components/evals/trace-viewer-adapter";
import { hasReplayArtifacts } from "@/components/evals/browser-step-replay";
import { SPAN_LOAD_FAILURE_CONSEQUENCE } from "@/components/evals/turn-trace-spans";
import {
  liveSessionTrace,
  swarmCellKey,
  type JourneyRunStreamState,
  type SwarmCellLiveStatus,
} from "./use-journey-run-stream";
import { summaryTargetKey, type SwarmTargetColumn } from "./swarm-targets";
import { usePersistedSessionTrace } from "./use-persisted-session-trace";
import { shortBundleHash } from "@/components/plugins/plugin-presentation";
import { ErrorCard } from "@/components/ui/error-card";
import {
  humanizeSwarmAttemptError,
  isAccountLimit,
  isBusyReservationRefusal,
} from "@/shared/swarm-attempt-error";
import {
  describeProviderRateLimit,
  describeSwarmAttemptFailure,
  providerLabelForModelId,
} from "./session-rate-limit";

export type SwarmMatrixCellOutcome =
  "pending" | "running" | "succeeded" | "failed" | "rate_limited";

const CELL_META: Record<
  SwarmMatrixCellOutcome,
  { label: string; dot: string; text: string }
> = {
  pending: {
    label: "Pending",
    dot: "bg-muted-foreground/40",
    text: "text-muted-foreground",
  },
  running: {
    label: "Running",
    dot: "bg-muted-foreground animate-pulse",
    text: "text-muted-foreground",
  },
  succeeded: {
    label: "Ran",
    dot: "bg-success",
    text: "text-success",
  },
  failed: {
    label: "Broke",
    dot: "bg-destructive",
    text: "text-destructive",
  },
  rate_limited: {
    label: "Limited",
    dot: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
  },
};

/** The execution plane's own record of one attempt (`journeyRunAttempts`). */
export type SwarmAttemptOutcome = {
  status: "pending" | "running" | "succeeded" | "failed" | "rate_limited";
  errorCode?: string | null;
  errorMessage?: string | null;
  /** The session's execution record, raw; read through `readExecutionRecord`. */
  execution?: unknown;
};

const TERMINAL_ATTEMPT_STATUSES = new Set([
  "succeeded",
  "failed",
  "rate_limited",
]);

export function resolveSwarmCellOutcome(args: {
  liveStatus?: SwarmCellLiveStatus;
  session?: JourneySessionRow | null;
  attempt?: SwarmAttemptOutcome | null;
  runStatus: string;
}): SwarmMatrixCellOutcome {
  const { liveStatus, session, attempt, runStatus } = args;

  // The attempt row OUTRANKS everything once terminal. It is the only record
  // of what the runner actually decided; the `chatSessions` lifecycle is a
  // different plane that says nothing about whether the attempt succeeded.
  // Without this, a rate-limited attempt whose session row sits at `active`
  // rendered as a green "done" — the run reported 20 of 20 sessions complete
  // while every one of them had been refused by the provider.
  if (attempt && TERMINAL_ATTEMPT_STATUSES.has(attempt.status)) {
    return attempt.status as SwarmMatrixCellOutcome;
  }
  if (
    liveStatus === "succeeded" ||
    liveStatus === "failed" ||
    liveStatus === "rate_limited"
  ) {
    return liveStatus;
  }
  // A historical row may have a settled session but no execution-plane row.
  // Prefer its recorded lifecycle to stale "running" stream updates.
  if (!attempt && session?.verdict) {
    if (session.verdict.lifecycle === "ran") return "succeeded";
    if (session.verdict.lifecycle === "limited") return "rate_limited";
    if (
      session.verdict.lifecycle === "broke" ||
      session.verdict.lifecycle === "withdrawn"
    ) {
      return "failed";
    }
  }

  if (liveStatus && liveStatus !== "pending") {
    return liveStatus;
  }
  // A claimed attempt is running even before its stream connects or a first
  // transcript is saved. Most rows deliberately have no live subscription.
  if (attempt?.status === "running" && runStatus === "running") {
    return "running";
  }
  if (!session) {
    // Unpersisted attempt: pending while the run is live; otherwise treat as
    // failed-shaped empty (host summary failures show as Fail via liveStatus
    // or missing rows under a non-running run stay pending until selected).
    if (runStatus === "running") return "pending";
    return "pending";
  }
  if (session.status === "failed") return "failed";
  if (session.status === "rate_limited") return "rate_limited";
  if (session.status === "completed" || session.status === "succeeded") {
    return "succeeded";
  }
  // Chat-session lifecycle often sticks at `active` after the journey run
  // finishes — that is NOT "still running". Only pulse Running while the
  // journey run itself is in flight.
  if (session.status === "running" || session.status === "active") {
    if (runStatus === "running") return "running";
    // Run is over and the lifecycle never advanced. With no attempt row to
    // consult (pre-`journeyRunAttempts` runs), the transcript is the only
    // evidence left — and a session that recorded nothing did not succeed,
    // whatever the run summary counted it as.
    if ((session.messageCount ?? 0) > 0) return "succeeded";
    return runStatus === "rate_limited" ? "rate_limited" : "failed";
  }
  if (runStatus === "running") return "running";
  return "pending";
}

type SessionResultMeta = { label: string; dot: string; text: string };

const SESSION_RESULT_META = {
  goalPassed: { label: "Goal passed", dot: "bg-success", text: "text-success" },
  goalFailed: {
    label: "Goal failed",
    dot: "bg-destructive",
    text: "text-destructive",
  },
  didNotRun: {
    label: "Did not run",
    dot: "bg-warning",
    // Light `text-warning` is a mid-yellow at ~2:1 on the page background, too
    // faint for a small label; amber-700 clears AA there.
    text: "text-amber-700 dark:text-warning",
  },
} satisfies Record<string, SessionResultMeta>;

/**
 * One status per session chip. Execution and goal grading used to render as
 * two statuses side by side ("Broke" next to "Goal result: Failed"), which read
 * as two verdicts on one session. A goal verdict outranks the execution that
 * produced it. "Did not run" is reserved for sessions that never produced a
 * conversation: a session that broke partway through still ran, and while the
 * judge grades its transcript it can still end up passed or failed. Everything
 * without a goal verdict keeps a neutral label.
 */
function sessionResultMeta(
  outcome: SwarmMatrixCellOutcome,
  verdict: SwarmSessionVerdict | undefined,
  hasTranscript: boolean,
): SessionResultMeta {
  if (!verdict) {
    // A failed attempt lands before its verdict does. With a transcript the
    // judge may still grade it, so it reads "Broke" in gray, not "Did not run".
    // A rate-limited attempt with a transcript is `broke` in the SDK too.
    if ((outcome === "failed" || outcome === "rate_limited") && hasTranscript) {
      return { ...CELL_META.pending, label: CELL_META.failed.label };
    }
    if (outcome === "failed" || outcome === "rate_limited") {
      return SESSION_RESULT_META.didNotRun;
    }
    return outcome === "succeeded"
      ? { ...CELL_META.pending, label: CELL_META.succeeded.label }
      : CELL_META[outcome];
  }
  if (verdict.verdict === "passed") return SESSION_RESULT_META.goalPassed;
  if (verdict.verdict === "failed") return SESSION_RESULT_META.goalFailed;
  if (verdict.lifecycle === "pending" || verdict.lifecycle === "running") {
    return CELL_META[verdict.lifecycle];
  }
  // `limited` and `executionFailed` already mean no transcript; `withdrawn`
  // comes from the cancel error code alone, so a session canceled mid-
  // conversation needs the transcript check.
  if (
    verdict.lifecycle === "limited" ||
    (verdict.lifecycle === "withdrawn" && !hasTranscript) ||
    verdict.reason === "executionFailed"
  ) {
    return SESSION_RESULT_META.didNotRun;
  }
  return { ...CELL_META.pending, label: swarmVerdictLabel(verdict) };
}

/**
 * One session chip: `<host> #<n> · <result>`. Kept `data-testid`
 * "swarm-host-cell" from the old grid so outcome assertions carry over.
 */
export function SwarmHostCell({
  hostLabel,
  showHostLabel = true,
  sessionIndex,
  outcome,
  verdict,
  hasTranscript = false,
  selected,
  onSelect,
}: {
  hostLabel: string;
  /**
   * Off when the matrix is already filtered to one target: the column header
   * above these chips names it, so repeating it per chip only competes for
   * width. The name stays in `aria-label` either way.
   */
  showHostLabel?: boolean;
  sessionIndex: number;
  outcome: SwarmMatrixCellOutcome;
  goalScore?: SessionGoalScore;
  verdict?: SwarmSessionVerdict;
  /** The session has messages, saved or still streaming. */
  hasTranscript?: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const meta = sessionResultMeta(outcome, verdict, hasTranscript);
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid="swarm-host-cell"
      data-outcome={outcome}
      aria-label={`Open session ${
        sessionIndex + 1
      } on ${hostLabel} (${meta.label})`}
      className={cn(
        // These chips sit in a narrow target column and their parts can exceed
        // it: an execution target's name is free text, and a generated
        // environment can run to a full sentence. Wrapping BETWEEN parts keeps
        // each one intact and inside the border — laid out without it, the name
        // broke one word per line and stretched the chip to the height of the
        // sentence. The name is also the only part that can lose characters and
        // still read, so it truncates while the status parts hold their size.
        "inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors",
        "hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "border-primary bg-primary/5"
          : "border-border/50 bg-background/60",
      )}
    >
      {showHostLabel ? (
        <span className="min-w-0 truncate font-medium text-foreground/80">
          {hostLabel}
        </span>
      ) : null}
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
        #{sessionIndex + 1}
      </span>
      <span className={cn("size-1.5 shrink-0 rounded-full", meta.dot)} />
      <span
        className={cn("shrink-0 whitespace-nowrap font-semibold", meta.text)}
      >
        {meta.label}
      </span>
    </button>
  );
}

export type SwarmMatrixSelection = {
  /** Canonical target key (`targetId ?? hostId` — D2). */
  targetKey: string;
  hostId: string;
  sessionIndex: number;
  chatSessionId: string;
};

export function SwarmSessionsMatrix({
  runId,
  targets,
  sessionsPerTarget,
  sessions,
  hostSummaries,
  stream,
  runStatus,
  selection,
  onSelect,
  targetKeyFilter,
}: {
  runId: string;
  /** One column per execution target (per-target model — B6). */
  targets: SwarmTargetColumn[];
  sessionsPerTarget: number;
  sessions: JourneySessionRow[];
  hostSummaries: Array<{
    hostId: string;
    targetId?: string;
    total: number;
    succeeded: number;
    failed: number;
    rateLimited: number;
  }>;
  stream: JourneyRunStreamState;
  runStatus: string;
  selection: SwarmMatrixSelection | null;
  onSelect: (sel: SwarmMatrixSelection) => void;
  /** When set, only render session chips for this target. */
  targetKeyFilter?: string;
}) {
  const sessionByChatId = useMemo(() => {
    const map = new Map<string, JourneySessionRow>();
    for (const s of sessions) {
      map.set(s.chatSessionId, s);
    }
    return map;
  }, [sessions]);

  const rows = Math.max(1, sessionsPerTarget);
  const visibleTargets = targetKeyFilter
    ? targets.filter((target) => target.key === targetKeyFilter)
    : targets;

  return (
    <div className="min-w-0" data-testid="swarm-sessions-matrix">
      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Results
      </p>
      <div className="flex flex-wrap gap-1.5">
        {visibleTargets.flatMap((target) => {
          // Per-TARGET minted cell ids (shared mint — env targets key on the
          // environmentId identity, so two same-host targets never collide).
          const cellIds = Array.from({ length: rows }, (_, sessionIndex) =>
            swarmAttemptChatSessionId(runId, target.identity, sessionIndex),
          );
          const listed = cellIds.filter((id) => sessionByChatId.has(id)).length;
          return cellIds.map((chatSessionId, sessionIndex) => {
            const convexSession = sessionByChatId.get(chatSessionId);
            const liveStatus =
              stream.cellStatus[swarmCellKey(target.key, sessionIndex)];
            let outcome = resolveSwarmCellOutcome({
              liveStatus,
              session: convexSession,
              runStatus,
            });
            // Unpersisted failures never appear in listSessionsByJourneyRun.
            // When the target rollup reports failures and this slot has no
            // Convex row (and isn't live-running), mark Fail so the chips
            // match the run summary.
            if (
              !convexSession &&
              (!liveStatus || liveStatus === "pending") &&
              runStatus !== "running"
            ) {
              const hs = hostSummaries.find(
                (h) => summaryTargetKey(h) === target.key,
              );
              const unlistedFailed = hs
                ? Math.min(hs.failed, Math.max(0, hs.total - listed))
                : 0;
              // Fill failed slots from the end of the session index range so
              // succeeded slots (usually early indices) stay Done.
              if (
                unlistedFailed > 0 &&
                sessionIndex >= sessionsPerTarget - unlistedFailed
              ) {
                outcome = "failed";
              }
            }
            const selected =
              selection?.targetKey === target.key &&
              selection.sessionIndex === sessionIndex;
            return (
              <SwarmHostCell
                key={`${target.key}:${sessionIndex}`}
                hostLabel={target.label}
                showHostLabel={!targetKeyFilter}
                sessionIndex={sessionIndex}
                outcome={outcome}
                goalScore={convexSession?.goalScore}
                verdict={convexSession?.verdict}
                hasTranscript={
                  (convexSession?.messageCount ?? 0) > 0 ||
                  // The stream can report the cell failed before Convex
                  // counts the messages it already carried.
                  (liveSessionTrace(stream.sessions[chatSessionId])?.messages
                    ?.length ?? 0) > 0
                }
                selected={selected}
                onSelect={() =>
                  onSelect({
                    targetKey: target.key,
                    hostId: target.hostId,
                    sessionIndex,
                    chatSessionId,
                  })
                }
              />
            );
          });
        })}
      </div>
    </div>
  );
}

/**
 * Live session detail — same Trace / Chat / Raw streaming surface as
 * playground (`TraceViewModeTabs` + `TraceViewer` with `forcedViewMode`).
 */
export function SwarmLiveStreamPane({
  selection,
  stream,
  convexSession,
  attempt,
  fallbackTrace,
  runStatus,
  onOpenCompleted,
  fillHeight = false,
  autoFollowing = false,
}: {
  selection: SwarmMatrixSelection | null;
  stream: JourneyRunStreamState;
  convexSession: JourneySessionRow | null;
  /**
   * The selected session's attempt row, where the caller has it. It outranks
   * the session lifecycle, which can read `completed` on a session the
   * provider refused — see `resolveSwarmCellOutcome`.
   */
  attempt?: SwarmAttemptOutcome | null;
  fallbackTrace: TraceEnvelope | null;
  runStatus: string;
  /** Open the full ShareUsageThreadDetail for a completed Convex session. */
  onOpenCompleted: (session: JourneySessionRow) => void;
  /** Fill the parent's height instead of capping the trace viewport. */
  fillHeight?: boolean;
  /**
   * True while the pane is following the run rather than a session the viewer
   * chose. Worth saying out loud: it explains why the view moves on its own, and
   * that clicking a session stops it.
   */
  autoFollowing?: boolean;
}) {
  // Match playground default: Chat while the stream is live.
  const [viewMode, setViewMode] = useState<TraceViewMode>("chat");
  // The Replay tab's mode lives outside the shared `TraceViewMode` union (see
  // trace-view-mode-tabs.tsx), so it rides its own flag.
  const [replayActive, setReplayActive] = useState(false);

  useEffect(() => {
    // Reset to Chat when the selected cell changes so each session opens on
    // the streaming-friendly view (same idea as playground turn start).
    setViewMode("chat");
    setReplayActive(false);
  }, [selection?.chatSessionId]);

  // Completed / late-open sessions: SSE buffer is gone — load the persisted
  // transcript blob the same way ShareUsageThreadDetail does.
  const persisted = usePersistedSessionTrace(convexSession?.id ?? null);
  const { isAuthenticated } = useConvexAuth();
  const sessionHost = useHostSnapshotForSession(convexSession?.id ?? null);
  const targetHost = useHostSnapshotForHost(
    convexSession ? null : (selection?.hostId ?? null),
    isAuthenticated,
  );
  const resolvedHost = convexSession ? sessionHost : targetHost;

  // The live SSE trace wins for the transcript — it is ahead of the persisted
  // blob while the run is going. But its browser artifacts are only the LIVE
  // frames: no video (there is none until the run ends) and no render
  // observations. The persisted query is where the final ones arrive, and it
  // keeps polling after the run finishes, so overlay them on top of the fallback
  // rather than letting a lingering live trace hide the finished recording.
  const displayTrace: TraceEnvelope | null = useMemo(() => {
    if (!fallbackTrace) return persisted.trace;
    const finalized = persisted.trace;
    if (!finalized) return fallbackTrace;
    // A late SSE subscriber can receive lifecycle events without messages.
    // Prefer the fuller transcript instead of letting that empty envelope
    // hide the saved conversation. Live wins ties while text is streaming.
    const transcript =
      (finalized.messages?.length ?? 0) > (fallbackTrace.messages?.length ?? 0)
        ? finalized
        : fallbackTrace;
    return {
      ...transcript,
      ...(finalized.recordedContext
        ? { recordedContext: finalized.recordedContext }
        : {}),
      ...(finalized.widgetRenderObservations?.length
        ? { widgetRenderObservations: finalized.widgetRenderObservations }
        : {}),
      // Persisted steps supersede the live frames once they exist: same steps,
      // full-resolution screenshots, and a `videoOffsetMs` to seek with.
      ...(finalized.browserInteractionSteps?.length
        ? { browserInteractionSteps: finalized.browserInteractionSteps }
        : {}),
      ...(finalized.videoUrl ? { videoUrl: finalized.videoUrl } : {}),
      // Saved model requests exist only on the persisted side — the live
      // stream never carries them — so a finished session still held in the
      // stream buffer would otherwise keep Raw on the fallback. Overlaid with
      // their load state, so Raw can tell "still loading" and "failed to load"
      // from "none were saved".
      ...(finalized.requestPayloads
        ? { requestPayloads: finalized.requestPayloads }
        : {}),
      ...(finalized.requestPayloadsError
        ? { requestPayloadsError: finalized.requestPayloadsError }
        : {}),
      ...(finalized.requestPayloadsPending
        ? { requestPayloadsPending: true }
        : {}),
      // Spans and their clock, on the same terms as the artifacts above: the
      // live swarm stream emits no `trace_snapshot`, so `fallbackTrace` never
      // carries spans and the Trace tab stayed EMPTY for any session still held
      // in the stream buffer — the BB-153 re-anchoring simply never reached
      // this pane in that window. Overlaid, not merged, and only when the
      // persisted side actually has them, so a live turn that hasn't persisted
      // yet keeps whatever the stream is showing rather than flickering to
      // nothing (cubic).
      ...(finalized.spans?.length
        ? {
            spans: finalized.spans,
            ...(typeof finalized.traceStartedAtMs === "number"
              ? { traceStartedAtMs: finalized.traceStartedAtMs }
              : {}),
            ...(typeof finalized.traceEndedAtMs === "number"
              ? { traceEndedAtMs: finalized.traceEndedAtMs }
              : {}),
          }
        : {}),
    };
  }, [fallbackTrace, persisted.trace]);

  // Replay availability — the SHARED predicate, so this pane's tab and the
  // viewer's panel can't disagree about (say) an empty-string videoUrl.
  // `replayActive` is component state that survives a cell switch, so clamp it
  // rather than resetting: flipping back restores the view.
  const hasReplay = hasReplayArtifacts(displayTrace ?? {});
  const showReplay = replayActive && hasReplay;

  if (!selection) {
    return (
      <div
        className={cn(
          "flex min-h-[12rem] items-center justify-center rounded-lg border border-dashed border-border/50 bg-muted/10 px-4 text-center text-[12px] text-muted-foreground",
          fillHeight && "h-full",
        )}
        data-testid="swarm-live-pane-empty"
      >
        Select a cell to watch the live stream
      </div>
    );
  }

  const live = stream.sessions[selection.chatSessionId];
  const outcome = resolveSwarmCellOutcome({
    liveStatus:
      stream.cellStatus[
        swarmCellKey(selection.targetKey, selection.sessionIndex)
      ],
    session: convexSession,
    attempt,
    runStatus,
  });
  const isTerminal =
    outcome === "succeeded" ||
    outcome === "failed" ||
    outcome === "rate_limited";
  const { label: statusLabel, Icon: StatusIcon } = sessionStatusPresentation(
    outcome,
    convexSession?.verdict,
  );
  const isStreaming = outcome === "running" || outcome === "pending";
  // A rate-limited session is either MCPJam's account limit or the user's own
  // provider throttling their key. Only the second gets the card — the first is
  // lifted by credit or BYOK, and this copy would point at the wrong fix. The
  // attempt row decides it: a whole-run spend-cap finalize stamps its code with
  // no message, so the stream's text alone cannot tell the two apart. A busy
  // reservation is a third thing: MCPJam's own wait, with no provider involved.
  // Until the row lands the live event decides it, by the code it carries
  // beside the humanized sentence, and by the sentence when it did not. Every
  // reading of the failure below goes by that one code, so a pane that is ahead
  // of its row words the session the way the row will.
  const errorCode = attempt?.errorCode ?? live?.errorCode;
  const rateLimitInfo =
    outcome === "rate_limited"
      ? humanizeSwarmAttemptError(
          attempt?.errorMessage ?? live?.errorMessage ?? null,
          errorCode,
        )
      : null;
  const rateLimitCode = errorCode ?? rateLimitInfo?.code;
  const providerRateLimit =
    rateLimitInfo &&
    !isAccountLimit(rateLimitInfo.message, rateLimitCode) &&
    !isBusyReservationRefusal(rateLimitCode, rateLimitInfo.message)
      ? describeProviderRateLimit(
          providerLabelForModelId(convexSession?.modelId),
        )
      : null;
  const showLoading = !displayTrace && (isStreaming || persisted.loading);
  const emptyCompletedTrace =
    outcome === "succeeded" &&
    persisted.trace !== null &&
    !persisted.loading &&
    (displayTrace?.messages?.length ?? 0) === 0;
  const failureInfo =
    outcome === "failed" || outcome === "rate_limited"
      ? humanizeSwarmAttemptError(
          attempt?.errorMessage ?? live?.errorMessage,
          errorCode,
        )
      : null;

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-2 bg-background/80",
        fillHeight ? "h-full flex-1" : "rounded-lg border border-border/60 p-3",
      )}
      data-testid="swarm-live-pane"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[12px] font-semibold">
            Session #{selection.sessionIndex + 1}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 shrink-0">
          {autoFollowing ? (
            <span
              className="rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
              title="Following the run — pick a session to stay on it"
              data-testid="swarm-live-pane-following"
            >
              Following
            </span>
          ) : null}
          {isStreaming || persisted.loading ? (
            <Loader2
              className="size-3 animate-spin text-muted-foreground"
              aria-hidden
            />
          ) : (
            <StatusIcon className="size-3 text-muted-foreground" aria-hidden />
          )}
          <span className="text-[11px] font-semibold text-muted-foreground">
            {statusLabel}
          </span>
        </span>
      </div>

      {providerRateLimit ? (
        <div data-testid="swarm-live-pane-rate-limit">
          <ErrorCard error={providerRateLimit} />
        </div>
      ) : failureInfo || live?.errorMessage ? (
        <div data-testid="swarm-live-pane-failure">
          <ErrorCard
            error={describeSwarmAttemptFailure(
              attempt?.errorMessage ?? live?.errorMessage,
              errorCode,
              providerLabelForModelId(convexSession?.modelId),
            )}
          />
        </div>
      ) : null}

      {/* Setup notes for this session — e.g. a host built-in that was
          deliberately not advertised. Shown as its own line, not folded into
          the error slot: the session is healthy, it just ran with less than the
          host config asked for, and a silently absent tool reads as a bug. */}
      {live?.notices?.length ? (
        <ul
          className="flex flex-col gap-1"
          data-testid="swarm-live-pane-notices"
        >
          {live.notices.map((notice, i) => (
            <li
              key={`${notice.kind}:${notice.toolId ?? ""}:${i}`}
              className="flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400"
            >
              <Info className="mt-[1px] size-3 shrink-0" aria-hidden />
              <span className="min-w-0">{notice.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Which plugin bundle produced this transcript. A swarm transcript is
          the only record of what a simulated session ran with, and a plugin
          re-import silently changed the answer until the run snapshot started
          carrying it. Read-only provenance, not a restorable pin — and shown
          only when the target pinned one. */}
      {persisted.pluginVersions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Plugins
          </span>
          {persisted.pluginVersions.map((version) => (
            <span
              key={version.pluginVersionId}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-1.5 py-0.5 text-[11px]"
              title={`Plugin version ${version.pluginVersionId} · bundle ${version.bundleHash}`}
            >
              <span className="text-foreground">{version.name}</span>
              <span className="font-mono text-[10px] text-muted-foreground">
                {shortBundleHash(version.bundleHash)}
              </span>
            </span>
          ))}
        </div>
      ) : null}

      <div data-testid="swarm-live-trace-view-tabs">
        <TraceViewModeTabs
          layout="fullWidth"
          appearance="segment"
          mode={viewMode}
          onModeChange={(next) => {
            if (next === "tools") return;
            setReplayActive(false);
            setViewMode(next);
          }}
          showToolsTab={false}
          // Swarms are the one surface that runs Computer Use, so they produce
          // the richest recording — the Replay tab is where you watch it back.
          showBrowserTab={hasReplay}
          browserActive={showReplay}
          onSelectBrowser={() => setReplayActive(true)}
        />
      </div>

      {/* The timeline says "No timing data recorded" whenever it has no spans,
          which is a claim about the SESSION — and it is false when the spans
          were recorded and the fetch is what failed. Saying nothing next to it
          is BB-153 over again. The no-trace branch below cannot carry this:
          the transcript loading fine while its span blobs fail is exactly the
          case, and it renders the viewer.

          Gated on the DISPLAYED trace having no spans, not merely on the span
          fetch having failed (cubic). `persisted.spanError` describes the
          persisted read alone; if what the viewer ends up showing has real
          spans from anywhere, this warning would be contradicting the timeline
          it sits above. */}
      {displayTrace && persisted.spanError && !displayTrace.spans?.length ? (
        <div
          className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[11px] text-warning-foreground"
          data-testid="swarm-live-pane-span-error"
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden />
          {persisted.spanError} — {SPAN_LOAD_FAILURE_CONSEQUENCE}.
        </div>
      ) : null}

      {/* TraceViewer (fillContent) must be a flex child; otherwise nested
          flex-1 / min-h-0 inside TraceTimeline collapse and paint empty. */}
      <div
        className={cn(
          "flex min-h-[14rem] flex-1 flex-col overflow-hidden rounded-md border border-border/40 p-3",
          !fillHeight && "max-h-[min(70vh,36rem)]",
        )}
      >
        {displayTrace &&
        resolvedHost.status === "ready" &&
        (!emptyCompletedTrace ||
          displayTrace.spans?.length ||
          showReplay ||
          viewMode !== "chat") ? (
          <TraceViewer
            trace={displayTrace}
            hostSnapshot={resolvedHost.snapshot}
            model={modelDefinitionForId(convexSession?.modelId)}
            toolsMetadata={{}}
            toolServerMap={{}}
            connectedServerIds={[]}
            chromeDensity="compact"
            hideToolbar
            forcedViewMode={showReplay ? "browser" : viewMode}
            hideInternalScreenshotCalls
            isLoading={isStreaming && !fallbackTrace}
            fillContent
            frame="none"
            // Read off the trace being DISPLAYED, not off `persisted`, so the
            // clock always describes the spans actually on screen. The merge
            // above carries the persisted anchor in with the persisted spans,
            // as one unit — which is the only way the two can't disagree. A
            // stream showing its own spans (none today) would get `null` and
            // relative offsets, not the persisted session's clock.
            traceStartedAtMs={displayTrace.traceStartedAtMs ?? null}
            traceEndedAtMs={displayTrace.traceEndedAtMs ?? null}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-center text-xs text-muted-foreground">
            {displayTrace && resolvedHost.status === "unavailable" ? (
              <span role="alert">
                Could not load this session's host configuration.
              </span>
            ) : (persisted.error ?? persisted.spanError) ? (
              <ErrorCard
                error={persisted.error ?? persisted.spanError}
              />
            ) : showLoading ||
              (displayTrace && resolvedHost.status === "loading") ? (
              <TranscriptEmptyState
                kind={
                  displayTrace || persisted.loading ? "loading" : "streaming"
                }
              />
            ) : (
              <TranscriptEmptyState
                kind="unrecorded"
                execution={
                  (convexSession?.messageCount ?? 0) > 0 ||
                  (displayTrace?.spans?.length ?? 0) > 0
                    ? "observed"
                    : "unknown"
                }
              />
            )}
          </div>
        )}
      </div>

      {isTerminal && convexSession ? (
        <button
          type="button"
          className="self-start text-[11px] font-medium text-primary hover:underline"
          onClick={() => onOpenCompleted(convexSession)}
        >
          Open full session detail
        </button>
      ) : null}
    </div>
  );
}
