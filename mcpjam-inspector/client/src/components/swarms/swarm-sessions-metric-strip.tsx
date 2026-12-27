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
import { cn } from "@/lib/utils";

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
   * session in the project.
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
  emptyMessage = "No run metrics recorded",
}: {
  metrics: SwarmSessionMetrics | null | undefined;
  inline?: boolean;
  judge?: ReactNode;
  emptyMessage?: string;
}) {
  const sessionMetrics = metrics?.sessionCount ? metrics : undefined;
  if (!sessionMetrics && !judge) return null;

  if (inline) {
    return (
      <section
        aria-label="Session metrics"
        className="@container max-h-[40dvh] shrink-0 overflow-y-auto border-b border-border/60"
        data-testid="swarm-sessions-metric-shell"
      >
        <div className={cn(
          "grid grid-cols-2 px-1 sm:px-2",
          judge ? "@min-[43rem]:grid-cols-[1fr_1.25fr_1.25fr_1fr_1fr_1fr]" : "@min-[36rem]:grid-cols-[1fr_1.25fr_1.25fr_1fr_1fr]",
        )}>
          <SessionMetricsStripView metrics={sessionMetrics} testIdPrefix="swarm" inline />
          {judge}
        </div>
        {metrics !== undefined && !sessionMetrics && (
          <p className="px-4 pb-2 text-[11px] text-muted-foreground sm:px-5">
            {emptyMessage}
          </p>
        )}
      </section>
    );
  }

  return sessionMetrics ? <SwarmSessionsMetricsCard metrics={sessionMetrics} /> : null;
}

function SwarmSessionsMetricsCard({ metrics }: { metrics: SwarmSessionMetrics }) {
  const [expanded, setExpanded] = usePersistedBoolean(
    collapsibleSessionMetricsStorageKey(),
    true,
  );

  return (
    <CollapsibleSessionMetricsShell
      expanded={expanded}
      onExpandedChange={setExpanded}
      metrics={metrics}
      testIdPrefix="swarm"
    >
      <SessionMetricsStripView
        metrics={metrics}
        testIdPrefix="swarm"
        embedded
      />
    </CollapsibleSessionMetricsShell>
  );
}
