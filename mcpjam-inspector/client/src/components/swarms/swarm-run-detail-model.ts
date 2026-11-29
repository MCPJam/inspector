/**
 * Pure helpers for `/swarms/:swarmId` — which tab a live wave should open
 * on, and the launched-run rows the shared watch surface needs.
 *
 * The create wizard's Running step is the same matrix + stream. Once that
 * step is left (or the run is opened from the list) this page is the only
 * URL that can show it, so the mapping has to be deterministic from the
 * swarm run the detail page already holds.
 */
import type { SwarmDetailTab } from "@/lib/app-navigation";
import type { SwarmOverviewRun } from "@/lib/swarm-api";
import type { SwarmRunView } from "@/lib/swarm-run-view";
import type { SwarmWave } from "@/components/swarms/swarm-overview-panel";
import type {
  SwarmLaunchedRun,
  SwarmRunningColumn,
} from "@/components/swarms/new-swarm-running-step";

export interface SwarmDetailPersona {
  _id: string;
  name: string;
  role?: string;
  avatarShape?: number;
  avatarPalette?: number;
}

/**
 * The detail tab strip, in display order.
 *
 * Findings leads because it is what a reader wants from a settled wave. Run
 * trails: it is the watch surface, and a live wave reaches it through
 * {@link resolveSwarmRunDetailTab} rather than by being clicked, so leading
 * with it put an in-flight view first on a page that is usually read after
 * the fact.
 */
export const DETAIL_TAB_OPTIONS = [
  { value: "findings" as const, label: "Findings" },
  { value: "insights" as const, label: "Insights" },
  { value: "sessions" as const, label: "Sessions" },
  { value: "run" as const, label: "Run" },
] as const;

/**
 * Default landing: a live wave with no explicit tab opens the watch
 * surface (`run`). A finished wave, or an explicit `?tab=`, keeps the
 * parsed tab — including `?tab=run` on a settled wave, so the matrix
 * stays reachable after the strip flips to Complete.
 */
export function resolveSwarmRunDetailTab(args: {
  parsed: SwarmDetailTab;
  tabParam: string | null;
  sessionParam: string | null;
  live: boolean;
}): SwarmDetailTab {
  if (args.live && !args.tabParam && !args.sessionParam) return "run";
  return args.parsed;
}

/**
 * How far along a swarm run that is STILL GOING is, or `null` once it is not:
 * its launch has ended and every goal run reached a terminal.
 *
 * `done` counts every terminal session, succeeded, errored and rate-limited,
 * because this answers "how far along is the run", a different question from
 * "how much of it worked". A swarm run with nothing live returns `null` rather
 * than a full bar: a 100% progress bar on a finished swarm is noise. A launch
 * still starting goals is live even when every goal run it started has
 * finished.
 */
export function swarmRunLiveProgress(
  view: SwarmRunView,
): { done: number; total: number } | null {
  const live =
    view.state === "launching" ||
    view.runs.some((run) => run.status === "running");
  if (!live) return null;
  const { succeeded, errored, rateLimited, total } = view.totals.sessions;
  return { done: succeeded + errored + rateLimited, total };
}

/** Overview runs → the watch surface's per-goal rows. */
export function launchedRunsFromWave(
  runs: readonly SwarmOverviewRun[],
  personas: readonly SwarmDetailPersona[],
): SwarmLaunchedRun[] {
  const personaByName = new Map(personas.map((persona) => [persona.name, persona]));
  return runs.map((run) => {
    const persona = personaByName.get(run.personaName);
    return {
      runId: run.runId,
      journeyId: run.journeyRefId,
      personaId: persona?._id ?? run.personaName,
      personaName: run.personaName,
      personaRole: persona?.role ?? "",
      avatarShape: persona?.avatarShape,
      avatarPalette: persona?.avatarPalette,
      label: `${run.personaName} · ${run.journeyName}`,
      goalLabel: run.journeyName,
    };
  });
}

/**
 * Placeholder columns until `RunLiveBridge` snapshots land. Keys prefer a
 * matching host id so a late snapshot can replace them without a flicker
 * to a different identity; the label prefers the environment nickname.
 */
export function fallbackColumnsFromWave(
  runs: readonly SwarmOverviewRun[],
  hosts: readonly { hostId: string; name: string }[],
): SwarmRunningColumn[] {
  const hostByName = new Map(hosts.map((host) => [host.name, host]));
  const seen = new Map<string, SwarmRunningColumn>();
  for (const run of runs) {
    for (const target of run.targets ?? []) {
      const host = hostByName.get(target.hostName);
      const key = host?.hostId ?? target.hostName;
      if (seen.has(key)) continue;
      const envName = target.environmentName?.trim();
      seen.set(key, {
        key,
        hostId: host?.hostId,
        label: envName || target.hostName,
      });
    }
  }
  return [...seen.values()];
}

/**
 * What the page's tabs read of one swarm run. The run ids and names come from
 * the server's view, which holds every goal run; the rows (findings, targets)
 * come from the overview, which holds only the project's latest goal runs.
 * `rowsMissing` says the overview holds fewer runs than the view, so the tabs
 * that read rows must say so instead of showing a part as the whole.
 */
export function swarmRunScope(view: SwarmRunView, wave: SwarmWave) {
  const held = new Set(wave.runs.map((row) => row.runId));
  const dropped = view.runs.filter((run) => !held.has(run.runId));
  return {
    runIds: view.runs.map((run) => run.runId),
    runLabels: new Map(view.runs.map((run) => [run.runId, run.goalName])),
    goalLabels: new Map(view.runs.map((run) => [run.goalId, run.goalName])),
    rowsMissing: dropped.length > 0,
    /** The goals to run again: unarchived on the rows, and any the rows lack. */
    goalIds: [
      ...new Set([
        ...wave.runs.filter((row) => !row.journeyArchived).map((row) => row.journeyRefId),
        ...dropped.map((run) => run.goalId),
      ]),
    ],
  };
}
