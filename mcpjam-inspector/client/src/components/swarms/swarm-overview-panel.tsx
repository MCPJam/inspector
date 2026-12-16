/**
 * Shared Swarm wave presentation and rubric findings.
 *
 * Two honesty rules run through the whole panel:
 *
 *   - Denominators are the GRADED counts, never the session totals. Rubric
 *     grading is asynchronous, so "4 of 15" while eleven verdicts are still in
 *     flight would overstate the sample and understate the failure.
 *   - Absent is unknown. A missing `criterionSummary`, a missing
 *     `goalScoreSummary`, a zero graded count — each renders as "—" or as
 *     nothing at all, never as 0%.
 *
 */
import { useEffect, useMemo, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { JourneyHostLogoMark } from "@/components/swarms/journey-host-logo";
import {
  DEFAULT_PAGE_SIZE,
  SWARM_QUERIES,
  type JourneySessionRow,
  type RunServerAvailabilitySummary,
  type SwarmOverviewFinding,
  type SwarmOverviewRun,
  type SwarmOverviewTarget,
} from "@/lib/swarm-api";
import {
  formatCriterion,
  isKnownPredicateKind,
} from "@/shared/predicate-kinds";
import { targetKeySuffix } from "@/lib/eval-target-key";
import type { SwarmRunState } from "@/lib/swarm-run-view";

/**
 * Author label, else the predicate kind's label, else the raw criterion id.
 *
 * The label rules are delegated to `formatCriterion` so they stay defined once
 * across the authoring form, the run scorecard, and this panel. The raw-id
 * fallback stays local and is deliberate — a finding whose check no longer
 * appears in the run snapshot still has real counts, and inventing a friendly
 * name for it would be a guess (and `formatCriterion` has no id to fall back
 * to).
 */
export function findingName(finding: SwarmOverviewFinding): string {
  if (finding.kind !== undefined && isKnownPredicateKind(finding.kind)) {
    return formatCriterion({ ...finding, kind: finding.kind });
  }
  return finding.label?.trim() || finding.criterionId;
}

/**
 * Severity is DERIVED, not stored: `blocking` once at least half the graded
 * sessions failed the criterion, `degraded` otherwise.
 *
 * Never derived from a zero denominator. `failCount > 0` with
 * `sessionsGraded === 0` is a contradiction the backend cannot produce, but
 * `0 >= 0/2` is true, so an unguarded comparison would flag an empty run as
 * blocking on the one shape where we know nothing at all.
 */
export function findingSeverity(
  finding: SwarmOverviewFinding
): "blocking" | "degraded" {
  if (finding.sessionsGraded <= 0) return "degraded";
  return finding.failCount >= finding.sessionsGraded / 2
    ? "blocking"
    : "degraded";
}

/** "4 of 15 sessions" — the graded denominator only. */
export function findingSessionLabel(finding: SwarmOverviewFinding): string {
  return `${finding.failCount} of ${finding.sessionsGraded} session${
    finding.sessionsGraded === 1 ? "" : "s"
  }`;
}

/**
 * One wave's state as the UI must SAY it, shared by the list row and the run
 * page so the two can never disagree. The server works it out
 * (`swarmRuns:getSwarmRun` and the Overview's `swarmRuns`): `running` wins
 * over every terminal status, durable cancellation fields tell a Stop request
 * from an execution failure and survive refresh, and a launch still starting
 * goals is `launching`.
 */
export type SwarmWaveRunState = SwarmRunState;

/**
 * Chip treatment per wave state. `running` gets the run's own accent rather
 * than `runStatusChipClass`'s default neutral — the whole point of the pill is
 * that an active run is impossible to miss on return. `issues` stays neutral
 * for the reason `runStatusChipClass` already documents: an outcome, not a
 * verdict.
 */
export function swarmWaveRunStateChipClass(state: SwarmWaveRunState): string {
  switch (state) {
    case "launching":
    case "running":
      return "bg-primary/15 text-primary";
    case "stopping":
    case "stopped":
    case "issues":
      return "bg-muted text-muted-foreground";
    case "complete":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
  }
}

/** Short label for a wave state — list row pill and run-page header. */
export function swarmWaveRunStateLabel(state: SwarmWaveRunState): string {
  switch (state) {
    case "launching":
    case "running":
      return "Running";
    case "stopping":
      return "Stop requested";
    case "stopped":
      return "Stopped";
    case "issues":
      return "Completed with issues";
    case "complete":
      return "Complete";
  }
}

export type SwarmWave = {
  /** The swarm run's id: its route, and the key of its row. */
  waveId: string;
  state: SwarmWaveRunState;
  settled: boolean;
  /**
   * The swarm it was launched for, by name. Absent for a swarm run with none
   * to name, which falls back to the name its runs carry.
   */
  swarmName?: string;
  /**
   * The newest run of the wave the overview holds, absent while a launch has
   * started none. Every per-wave field a member could disagree on is read off
   * this one run, so the id and the title can never come from different
   * members.
   */
  anchor?: SwarmOverviewRun;
  createdAt: number;
  /** The overview's runs of this swarm run, newest first. */
  runs: SwarmOverviewRun[];
  /** Grouped server availability across all goals in this swarm run (absent on old runs). */
  serverAvailabilitySummary?: RunServerAvailabilitySummary;
};

export function waveSessionTotals(runs: readonly SwarmOverviewRun[]): {
  succeeded: number;
  total: number;
} {
  let succeeded = 0;
  let total = 0;
  for (const run of runs) {
    succeeded += run.summary.succeeded;
    total += run.summary.total;
  }
  return { succeeded, total };
}

/** Unique pinned targets across a wave (first-seen order). */
export function waveTargets(
  runs: readonly SwarmOverviewRun[]
): SwarmOverviewTarget[] {
  const seen = new Set<string>();
  const out: SwarmOverviewTarget[] = [];
  for (const run of runs) {
    for (const target of run.targets ?? []) {
      // By TARGET, so Sonnet at Low and at High on one client are two.
      const key = `${target.environmentName ?? ""}|${target.hostName}|${swarmTargetKey(target)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(target);
    }
  }
  return out;
}

/** Collapse unique names into a compact column label. */
/** Unique host display names across a wave (first-seen order). */
export function waveClientNames(
  targets: readonly SwarmOverviewTarget[]
): string[] {
  return [...new Set(targets.map((target) => target.hostName.trim()).filter(Boolean))];
}

const MAX_CLIENT_LOGOS = 3;

/** Compact host-logo strip for the Client column (HostCompatStrip-style). */
export function WaveClientLogoStrip({
  targets,
  hostStyleByName,
}: {
  targets: readonly SwarmOverviewTarget[];
  hostStyleByName: ReadonlyMap<string, string | null | undefined>;
}) {
  const names = waveClientNames(targets);
  if (names.length === 0) {
    return (
      <span className="text-xs text-muted-foreground" aria-hidden>
        —
      </span>
    );
  }
  const visible = names.slice(0, MAX_CLIENT_LOGOS);
  const overflow = names.length - visible.length;
  const title = names.join(", ");
  return (
    <span
      className="inline-flex max-w-full items-center justify-end gap-0.5 rounded-full border border-border/70 bg-muted/30 px-1.5 py-0.5"
      title={title}
      aria-label={title}
    >
      {visible.map((name) => (
        <JourneyHostLogoMark
          key={name}
          label={name}
          hostStyle={hostStyleByName.get(name)}
        />
      ))}
      {overflow > 0 ? (
        <span className="pl-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}

/** Unique environment display names across a wave (first-seen order). */
export function waveEnvironmentNames(
  targets: readonly SwarmOverviewTarget[]
): string[] {
  return [
    ...new Set(
      targets
        .map((t) => t.environmentName?.trim())
        .filter((name): name is string => Boolean(name))
    ),
  ];
}

/** Strip provider prefix (`openai/gpt-4o` → `gpt-4o`). */
export function shortModelLabel(modelId: string): string {
  const trimmed = modelId.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/** A swarm target's identity: its `targetKey`, else (older backends) its model. */
function swarmTargetKey(target: SwarmOverviewTarget): string {
  return target.targetKey || target.modelId;
}

export function formatWaveModelLabel(
  targets: readonly SwarmOverviewTarget[]
): string {
  if (targets.length === 0) return "—";
  // Only what differs: two efforts of one model read "Sonnet · Low" /
  // "Sonnet · High"; default targets read exactly as before.
  const keys = targets.map(swarmTargetKey);
  const models = [
    ...new Set(
      targets.map(
        (t) =>
          `${shortModelLabel(t.modelId)}${targetKeySuffix(
            swarmTargetKey(t),
            keys
          )}`
      )
    ),
  ];
  if (models.length === 1) return models[0]!;
  if (models.length === 2) return `${models[0]} +1`;
  return `${models.length} models`;
}

/**
 * Rubric findings for a Swarm Run wave — used on the detail Insights tab.
 * Journeys without findings are omitted; this is not a goal catalog.
 */
export function SwarmWaveFindingsList({
  runs,
  onOpenSession,
}: {
  runs: readonly SwarmOverviewRun[];
  /**
   * Open one session. The criterion is passed alongside it so the run page can
   * state WHAT was followed — a viewer who clicks a finding and lands on a bare
   * transcript has been given evidence with the claim removed.
   */
  onOpenSession: (sessionId: string, criterionId?: string) => void;
}) {
  const runsWithFindings = runs.filter((run) => run.findings.length > 0);
  if (runsWithFindings.length === 0) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="swarm-overview-no-findings"
      >
        No findings for this run.
      </p>
    );
  }
  return (
    <div
      className="flex flex-col gap-3"
      data-testid="swarm-overview-wave-findings"
    >
      {runsWithFindings.map((run) => (
        <WaveFindingsBlock
          key={run.runId}
          run={run}
          showJourneyLabel={runsWithFindings.length > 1}
          onOpenSession={onOpenSession}
        />
      ))}
    </div>
  );
}

function WaveFindingsBlock({
  run,
  showJourneyLabel,
  onOpenSession,
}: {
  run: SwarmOverviewRun;
  showJourneyLabel: boolean;
  onOpenSession: (sessionId: string, criterionId?: string) => void;
}) {
  return (
    <div
      data-testid="swarm-overview-journey"
      data-journey-id={run.journeyRefId}
      data-run-id={run.runId}
    >
      {showJourneyLabel ? (
        <p className="mb-1.5 truncate text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground/80">{run.journeyName}</span>
          {" · "}
          {run.personaName}
        </p>
      ) : null}
      <div className="flex flex-col gap-2" data-testid="swarm-overview-findings">
        {run.findings.map((finding) => (
          <FindingRow
            key={finding.criterionId}
            finding={finding}
            runId={run.runId}
            onOpenSession={onOpenSession}
          />
        ))}
      </div>
    </div>
  );
}

// ── findings ────────────────────────────────────────────────────────────────

function FindingRow({
  finding,
  runId,
  onOpenSession,
}: {
  finding: SwarmOverviewFinding;
  runId: string;
  onOpenSession: (sessionId: string, criterionId?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const severity = findingSeverity(finding);

  return (
    <div
      className={cn(
        "rounded-md border",
        severity === "blocking"
          ? "border-red-500/25 bg-red-500/[0.06]"
          : "border-amber-500/25 bg-amber-500/[0.06]"
      )}
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        data-testid="swarm-overview-finding"
        data-criterion-id={finding.criterionId}
      >
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white",
            severity === "blocking" ? "bg-red-600" : "bg-amber-500"
          )}
        >
          {severity}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {findingName(finding)}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {findingSessionLabel(finding)}
          {finding.pendingCount > 0
            ? ` · ${finding.pendingCount} still grading`
            : ""}
        </span>
        {finding.runStreak > 1 ? (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {finding.runStreak} runs
          </span>
        ) : null}
      </button>
      {expanded ? (
        <FindingSessions
          runId={runId}
          criterionId={finding.criterionId}
          onOpenSession={onOpenSession}
        />
      ) : null}
    </div>
  );
}

/**
 * The sessions a criterion actually failed on.
 *
 * Filtered CLIENT-side from the run's sessions: `criteria.results` exists only
 * on a COMPLETED grade, which is exactly the set we want — a pending or broken
 * grade asserts nothing about this criterion.
 *
 * The run is paginated to EXHAUSTION before the list is presented. A run is
 * bounded at hosts × sessionsPerTarget (≤50 rows), so that costs at most a page
 * or two — and the alternative is worse than slow: the headline count is over
 * every graded session in the run, so filtering one page would quietly show
 * "2 sessions" under a finding that says 4, with nothing on screen admitting
 * the list was partial.
 */
function FindingSessions({
  runId,
  criterionId,
  onOpenSession,
}: {
  runId: string;
  criterionId: string;
  onOpenSession: (sessionId: string, criterionId?: string) => void;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    SWARM_QUERIES.listSessionsByJourneyRun as any,
    { journeyRunId: runId } as any,
    { initialNumItems: Math.max(DEFAULT_PAGE_SIZE, 25) }
  );

  // Walk to the end of the run. Bounded by the run's own size, and each call
  // moves the status to `LoadingMore`, so this advances once per landed page
  // rather than spinning.
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(DEFAULT_PAGE_SIZE);
  }, [status, loadMore]);

  const rows = (results ?? []) as JourneySessionRow[];
  const failing = useMemo(
    () =>
      rows.filter((row) =>
        (row.criteria?.results ?? []).some(
          (r) => r.criterionId === criterionId && r.passed === false
        )
      ),
    [rows, criterionId]
  );

  // Hold the spinner until the run is fully loaded. Rendering the partial list
  // mid-walk would flash a shorter set of affected sessions than the finding's
  // own count claims — which is the exact discrepancy the walk exists to avoid.
  if (status !== "Exhausted") {
    return (
      <div className="flex items-center gap-2 border-t border-border/40 px-2.5 py-2 text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        Loading sessions…
      </div>
    );
  }

  return (
    <div className="border-t border-border/40 px-2.5 py-1.5">
      {failing.length === 0 ? (
        <p className="py-1 text-[11px] text-muted-foreground">
          No session in this run carries a failing verdict for this check.
        </p>
      ) : (
        <ul className="flex flex-col">
          {failing.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-1 py-1.5 text-left hover:bg-muted/60"
                onClick={() => onOpenSession(row.id, criterionId)}
                data-testid="swarm-overview-finding-session"
                data-session-id={row.id}
              >
                <span className="shrink-0 text-[11px] font-medium">
                  {row.personaLabel ?? row.visitorDisplayName ?? "Session"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                  {row.firstMessagePreview ?? ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
