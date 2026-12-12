/**
 * Metric strip for the Swarms Sessions tab, scoped to the current session
 * scope (a run wave, project-wide, or narrowed to a persona).
 *
 * Query + scope only; the tiles live in the shared
 * {@link SessionMetricsStripView} because User Testing renders the same
 * aggregate for a scenario. Fed by the server-computed
 * `journeyRuns:getSwarmSessionMetrics` so it never scans sessions client-side (and
 * so it doesn't lie under pagination).
 *
 * Renders nothing while loading or when there are no sessions. Wrap in an
 * ErrorBoundary at the mount site: `useQuery` on an undeployed backend query
 * throws, and the strip must degrade to nothing rather than white-screen the
 * tab.
 */
import { useQuery } from "convex/react";
import type { ReactNode } from "react";
import { SWARM_QUERIES, type SwarmSessionMetrics } from "@/lib/swarm-api";
import { SessionMetricsStripView } from "@/components/shared/session-metric-strip";
import {
  CollapsibleSessionMetricsShell,
  collapsibleSessionMetricsStorageKey,
} from "@/components/shared/collapsible-session-metrics-shell";
import { usePersistedBoolean } from "@/hooks/use-persisted-boolean";

export function SwarmSessionsMetricStrip({
  projectId,
  personaRefId,
  journeyRunIds,
  inline,
  judge,
}: {
  projectId: string;
  personaRefId: string | null;
  /**
   * The wave being displayed. Without it the strip aggregates every swarm
   * session in the project and labels the total "N sessions in scope", which
   * is a count of a cohort the page is not showing.
   */
  journeyRunIds?: readonly string[];
  inline?: boolean;
  judge?: ReactNode;
}) {
  const metrics = useQuery(
    SWARM_QUERIES.getSwarmSessionMetrics as any,
    (projectId
      ? {
          projectId,
          ...(personaRefId ? { personaRefId } : {}),
          ...(journeyRunIds?.length ? { journeyRunIds } : {}),
        }
      : "skip") as any
  ) as SwarmSessionMetrics | undefined;
  return <SwarmSessionsMetricStripView metrics={metrics} inline={inline} judge={judge} />;
}

/**
 * The strip from metrics already read, so a saved report can show the
 * numbers it froze. Renders nothing without sessions.
 */
export function SwarmSessionsMetricStripView({
  metrics,
  inline = false,
  judge,
}: {
  metrics: SwarmSessionMetrics | null | undefined;
  inline?: boolean;
  judge?: ReactNode;
}) {
  const [expanded, setExpanded] = usePersistedBoolean(
    inline ? "swarm:scoped-session-metrics-expanded" : collapsibleSessionMetricsStorageKey(),
    !inline,
  );

  const sessionMetrics = metrics?.sessionCount ? metrics : undefined;
  if (!sessionMetrics && !judge) return null;

  return (
    <CollapsibleSessionMetricsShell
      expanded={expanded}
      onExpandedChange={setExpanded}
      metrics={sessionMetrics}
      testIdPrefix="swarm"
      inline={inline}
      inlineExtra={judge}
    >
      {sessionMetrics && <SessionMetricsStripView
        metrics={sessionMetrics}
        testIdPrefix="swarm"
        embedded
        inline={inline}
      />}
    </CollapsibleSessionMetricsShell>
  );
}
