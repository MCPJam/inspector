import { useCallback, useMemo, useRef, useState } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  SWARM_QUERIES,
  type SwarmOverview,
  type SwarmOverviewCursor,
} from "@/lib/swarm-api";

type OverviewArgs = { projectId: string; before?: SwarmOverviewCursor };

const overviewQuery = makeFunctionReference<"query", OverviewArgs, SwarmOverview>(
  SWARM_QUERIES.getSwarmOverview,
);

export type SwarmOverviewPages = {
  /** The loaded pages as one overview; undefined until the first loads. */
  overview: SwarmOverview | undefined;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
};

/**
 * `journeyRuns:getSwarmOverview` page by page. Each older page reads from the
 * cursor the page before it answers now, so a new run on the first page moves
 * the later pages with it instead of leaving a gap.
 */
export function useSwarmOverviewPages(
  projectId: string | null,
  /** A swarm run to page back to, such as the one selected before a remount. */
  seekSwarmRunId?: string,
): SwarmOverviewPages {
  const [pageCount, setPageCount] = useState(1);
  const [cursors, setCursors] = useState<SwarmOverviewCursor[]>([]);
  const [pagedProjectId, setPagedProjectId] = useState(projectId);
  if (pagedProjectId !== projectId) {
    setPagedProjectId(projectId);
    setPageCount(1);
    setCursors([]);
  }

  const requests = useMemo(() => {
    if (!projectId) return {};
    const pages: Record<string, { query: typeof overviewQuery; args: OverviewArgs }> = {
      page0: { query: overviewQuery, args: { projectId } },
    };
    cursors.forEach((before, index) => {
      pages[`page${index + 1}`] = { query: overviewQuery, args: { projectId, before } };
    });
    return pages;
  }, [projectId, cursors]);
  const results = useQueries(requests);

  const pages = useMemo(
    () => loadedPages(results, cursors.length),
    [results, cursors.length],
  );
  // Each older page reads from the cursor the page before it answers now:
  // adjusted during render, React's pattern for state derived from props.
  const chain = cursorChain(pages, pageCount);
  const chained = JSON.stringify(chain) === JSON.stringify(cursors);
  if (!chained) setCursors(chain);

  const overview = useMemo(() => mergePages(pages), [pages]);
  const last = pages[pages.length - 1];
  // Every requested page has answered from the cursor the page before it
  // answers now: none is loading, or still holds rows read from a moved cursor.
  const complete = chained && pages.length === chain.length + 1;
  if (complete && pageCount > pages.length) setPageCount(pages.length);
  // While a page reloads, keep the rows it showed so a selection on it holds.
  const settled = useRef<{ projectId: string | null; overview: SwarmOverview } | null>(
    null,
  );
  if (complete && overview) settled.current = { projectId, overview };
  const shown =
    !complete && settled.current?.projectId === projectId
      ? settled.current.overview
      : overview;
  const loadingOlder = pages.length > 0 && !complete;
  const hasOlder = complete && last?.continueBefore != null;
  const seeking =
    seekSwarmRunId !== undefined &&
    hasOlder &&
    !overview?.swarmRuns.some((run) => run.swarmRunId === seekSwarmRunId);
  if (seeking) setPageCount(pages.length + 1);
  const loadOlder = useCallback(() => setPageCount((count) => count + 1), []);
  return { overview: shown, hasOlder, loadingOlder, loadOlder };
}

function cursorChain(
  pages: readonly SwarmOverview[],
  pageCount: number,
): SwarmOverviewCursor[] {
  const chain: SwarmOverviewCursor[] = [];
  for (const page of pages.slice(0, pageCount - 1)) {
    if (page.continueBefore == null) break;
    chain.push(page.continueBefore);
  }
  return chain;
}

/** The pages answered so far, stopping at the first still loading. */
function loadedPages(
  results: Record<string, unknown>,
  olderCount: number,
): SwarmOverview[] {
  const pages: SwarmOverview[] = [];
  for (let index = 0; index <= olderCount; index += 1) {
    const result = results[`page${index}`];
    if (result instanceof Error) throw result;
    if (result === undefined) break;
    pages.push(result as SwarmOverview);
  }
  return pages;
}

function mergePages(pages: readonly SwarmOverview[]): SwarmOverview | undefined {
  const [first, ...older] = pages;
  if (!first || older.length === 0) return first;
  const shown = new Set(first.swarmRuns.map((run) => run.swarmRunId));
  const merged = { ...first, runs: [...first.runs], swarmRuns: [...first.swarmRuns] };
  for (const page of older) {
    merged.runs.push(...page.runs);
    for (const swarmRun of page.swarmRuns) {
      if (shown.has(swarmRun.swarmRunId)) continue;
      shown.add(swarmRun.swarmRunId);
      merged.swarmRuns.push(swarmRun);
    }
    merged.runsConsidered += page.runsConsidered;
    merged.continueBefore = page.continueBefore;
  }
  return merged;
}
