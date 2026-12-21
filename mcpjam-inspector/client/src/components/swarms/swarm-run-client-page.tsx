/**
 * The client page a swarm run's goal runs used (HARN-266, acceptance
 * criterion 7), beside the run's heading. Each goal run records the page its
 * own launch read, so one swarm run can hold goal runs from both sides of a
 * switch; the label then says how many used each page.
 *
 * The swarm run's view doesn't carry the record, so each goal run is read as
 * the Run tab already reads it, and Convex shares that subscription.
 */
import { makeFunctionReference } from "convex/server";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  useRunClientPages,
  type RunRecordQuery,
} from "@/hooks/use-run-client-pages";
import {
  CLIENT_PAGE_HINT,
  clientPageLabels,
  type RecordedRun,
} from "@/lib/client-page-labels";
import { SWARM_QUERIES } from "@/lib/swarm-api";

const goalRunQuery: RunRecordQuery = makeFunctionReference<
  "query",
  { runId: string },
  RecordedRun | null
>(SWARM_QUERIES.getJourneyRun);

export function SwarmRunClientPage({ runIds }: { runIds: readonly string[] }) {
  const pages = useRunClientPages(goalRunQuery, runIds);
  if (!pages) return null;
  const labels = clientPageLabels(
    runIds,
    (runId) => pages.get(runId) ?? null,
    (covered) => `${covered.length} of ${runIds.length} goal runs`,
  );
  return labels.map((label) => (
    <Tooltip key={label}>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground"
          data-testid="swarm-run-client-page"
        >
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent>{CLIENT_PAGE_HINT}</TooltipContent>
    </Tooltip>
  ));
}
