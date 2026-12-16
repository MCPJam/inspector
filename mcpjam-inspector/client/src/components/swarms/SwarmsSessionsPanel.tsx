import { useEffect, useMemo, useRef, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import { useFreeHistoryAccess } from "@/components/billing/HistoryAccessNotice";
import {
  makeFunctionReference,
  type PaginationOptions,
  type PaginationResult,
} from "convex/server";
import { ArrowLeft, MessageSquare, Search } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { ScrollArea } from "@mcpjam/design-system/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { sessionCountLabel } from "@/components/connection/share-usage/session-list-format";
import { ShareUsageThreadDetail } from "@/components/connection/share-usage/ShareUsageThreadDetail";
import {
  SwarmSessionsGroupedList,
  SwarmSessionsGroupCount,
} from "@/components/swarms/SwarmSessionsGroupedList";
import { SwarmSessionsMetricStrip, SwarmSessionsMetricStripView } from "@/components/swarms/swarm-sessions-metric-strip";
import {
  SwarmSessionListSkeleton,
  SwarmSessionDetailSkeleton,
} from "@/components/swarms/swarm-sessions-skeleton";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import {
  DEFAULT_PAGE_SIZE,
  SWARM_QUERIES,
  groupSwarmSessionsByGoal,
  groupSwarmSessionsByRun,
  type JourneySessionRow,
} from "@/lib/swarm-api";

import { buildSwarmPath } from "@/lib/app-navigation";
import type { ProjectLinkTarget } from "@/components/sharing/project-link-share";
import {
  openingMessagePreview,
  SwarmSessionConversationRow,
} from "./swarm-session-conversation-row";
import {
  SwarmSessionsRunHistory,
  swarmSessionRunLabel,
} from "./swarm-sessions-run-history";
import type { SwarmPersonaIdentity } from "./swarm-persona-pill";
import { ScopedSwarmSessions } from "./scoped-swarm-sessions";
import { SwarmFilters } from "./swarm-filters";
import { cn } from "@/lib/utils";

type SessionsGroupBy = "session" | "run" | "goal";

const sessionsByPersona = makeFunctionReference<
  "query",
  { personaRefId: string; includeConversation: boolean; paginationOpts: PaginationOptions },
  PaginationResult<JourneySessionRow>
>(SWARM_QUERIES.listSessionsByPersona);

const sessionsByProject = makeFunctionReference<
  "query",
  { projectId: string; paginationOpts: PaginationOptions },
  PaginationResult<JourneySessionRow>
>(SWARM_QUERIES.listSessionsByProject);

export function SwarmsSessionsPanel({
  projectId,
  personas,
  hosts = [],
  personaRefId,
  onPersonaRefIdChange,
  initialThreadId,
  swarmRunId,
  runLabels,
  goalLabels,
  journeyRunIds,
}: {
  projectId: string;
  personas: readonly SwarmPersonaIdentity[];
  /** Project hosts — resolves display names for the host filter. */
  hosts?: ReadonlyArray<{ hostId: string; name: string }>;
  /** When set, narrows the list to that persona; `null` = all project sessions. */
  personaRefId: string | null;
  onPersonaRefIdChange: (personaRefId: string | null) => void;
  /** Deep-link session (`chatSessions` `_id`) to preselect. */
  initialThreadId?: string | null;
  swarmRunId?: string;
  /** Run-id → "Persona · Goal" for runs this session launched. */
  runLabels?: ReadonlyMap<string, string>;
  /** Goal id (`journeyRefId`) → display name for "By goal" grouping. */
  goalLabels?: ReadonlyMap<string, string>;
  /**
   * When set, keep only sessions whose `journeyRunId` is in this set (Swarm
   * Run detail). Filtered client-side over loaded pages — same pattern as the
   * host filter.
   */
  journeyRunIds?: ReadonlyArray<string> | ReadonlySet<string>;
}) {
  const filtered = Boolean(personaRefId);
  const {
    results: loadedRows,
    status,
    loadMore,
  } = usePaginatedQuery(
    personaRefId ? sessionsByPersona : sessionsByProject,
    personaRefId ? { personaRefId, includeConversation: true } : { projectId },
    { initialNumItems: Math.max(DEFAULT_PAGE_SIZE, 25) },
  );

  const runIdSet = useMemo(() => {
    if (!journeyRunIds) return null;
    return journeyRunIds instanceof Set
      ? journeyRunIds
      : new Set(journeyRunIds);
  }, [journeyRunIds]);

  // The metric strip needs the same wave as an array, and a fresh one each
  // render would resubscribe the query on every keystroke elsewhere.
  const metricRunIds = useMemo(
    () => (runIdSet ? [...runIdSet] : undefined),
    [runIdSet],
  );

  // Host / run-id filters — client-side over the loaded pages (there is no
  // per-host backend query; the persona filter stays server-side as before).
  // Remaining pages keep arriving as each one lands.
  const allRows = useMemo(
    () =>
      runIdSet
        ? loadedRows.filter(
            (r) => r.journeyRunId != null && runIdSet.has(r.journeyRunId)
          )
        : loadedRows,
    [loadedRows, runIdSet]
  );

  const [groupBy, setGroupBy] = useState<SessionsGroupBy>("run");
  const [runSearch, setRunSearch] = useState("");
  const [hostFilter, setHostFilter] = useState<string | null>(null);
  const hostNames = useMemo(
    () => new Map(hosts.map(({ hostId, name }) => [hostId, name])),
    [hosts],
  );
  const hostOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of allRows) {
      if (r.hostId && !seen.has(r.hostId)) {
        seen.set(
          r.hostId,
          r.conversation?.clientName || hostNames.get(r.hostId) || "Unknown client"
        );
      }
    }
    return Array.from(seen, ([hostId, name]) => ({ hostId, name }));
  }, [allRows, hostNames]);
  const rows = useMemo(
    () =>
      hostFilter ? allRows.filter((r) => r.hostId === hostFilter) : allRows,
    [allRows, hostFilter]
  );

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>();
  const appliedInitialRef = useRef(false);

  // Reset selection when the persona filter changes; re-seed from the deep
  // link when it still applies.
  const prevPersonaRef = useRef(personaRefId);
  useEffect(() => {
    if (prevPersonaRef.current === personaRefId) return;
    prevPersonaRef.current = personaRefId;
    appliedInitialRef.current = false;
    setHostFilter(null);
    setSelectedRunId(undefined);
    setSelectedThreadId(null);
  }, [personaRefId]);

  // Drop a selection the host filter just hid — the detail pane must not show
  // a session missing from the visible list.
  useEffect(() => {
    if (!hostFilter || !selectedThreadId) return;
    if (!rows.some((r) => r.id === selectedThreadId)) {
      setSelectedThreadId(null);
    }
  }, [hostFilter, rows, selectedThreadId]);

  // Apply deep-link once the matching row appears. Later pages keep arriving
  // on their own, so a target past the first page still applies when it lands.
  const prevInitialThreadRef = useRef(initialThreadId);
  if (prevInitialThreadRef.current !== initialThreadId) {
    prevInitialThreadRef.current = initialThreadId;
    appliedInitialRef.current = false;
    // Re-resolve each URL target against this run's rows before opening it.
    setRunSearch("");
    setSelectedThreadId(null);
  }
  useEffect(() => {
    if (appliedInitialRef.current || !initialThreadId) return;
    const linkedRow = rows.find(
      (row) =>
        row.id === initialThreadId &&
        (!personaRefId || row.personaRefId === personaRefId),
    );
    if (linkedRow) {
      appliedInitialRef.current = true;
      setSelectedRunId(linkedRow.journeyRunId ?? null);
      setSelectedThreadId(initialThreadId);
    }
  }, [initialThreadId, personaRefId, rows]);

  // Walk the feed as each page lands, but do NOT drain an unbounded project
  // history just because someone opened the Sessions tab. Automatic paging is
  // for work that needs rows it has not seen yet:
  //   - an unresolved deep link, until its row arrives
  //   - the run-scoped view, whose filter runs client-side over loaded pages
  // The plain feed gets a few pages, then hands the reader a Load more button.
  const AUTO_PAGE_LIMIT = 4;
  const [autoPagesLoaded, setAutoPagesLoaded] = useState(0);
  // The budget belongs to ONE feed. Switching persona (or project) swaps the
  // paginated query underneath us and Convex starts its results over, so a
  // budget left at the cap would leave the fresh feed stranded on page one
  // with no auto-paging. Re-key it to the new feed instead.
  const feedKey = filtered ? `persona:${personaRefId}` : `project:${projectId}`;
  const [autoPagesFeedKey, setAutoPagesFeedKey] = useState(feedKey);
  if (autoPagesFeedKey !== feedKey) {
    setAutoPagesFeedKey(feedKey);
    setAutoPagesLoaded(0);
  }
  const pendingDeepLink = Boolean(initialThreadId) && !appliedInitialRef.current;
  const autoPagingAllowed =
    pendingDeepLink || Boolean(runIdSet) || autoPagesLoaded < AUTO_PAGE_LIMIT;
  useEffect(() => {
    if (status !== "CanLoadMore" || !autoPagingAllowed) return;
    setAutoPagesLoaded((n) => n + 1);
    loadMore(DEFAULT_PAGE_SIZE);
    // `autoPagesLoaded` is a dep on purpose: each landed page re-evaluates the
    // budget, so the walk continues until the cap and then stops.
  }, [status, loadMore, autoPagingAllowed, autoPagesLoaded]);

  const runGroups = useMemo(() => groupSwarmSessionsByRun(rows), [rows]);
  const unfilteredRunGroups = useMemo(
    () =>
      hostFilter
        ? new Map(
            groupSwarmSessionsByRun(allRows).map((group) => [group.runId, group]),
          )
        : null,
    [allRows, hostFilter],
  );
  const goalGroups = useMemo(() => groupSwarmSessionsByGoal(rows), [rows]);
  const byRun = groupBy === "run";
  const labelForRun = (group: (typeof runGroups)[number]) =>
    swarmSessionRunLabel(
      unfilteredRunGroups?.get(group.runId) ?? group,
      runLabels,
      goalLabels,
    );
  const search = runSearch.trim().toLowerCase();
  const visibleRuns = search
    ? runGroups.filter((group) => labelForRun(group).toLowerCase().includes(search))
    : runGroups;
  const activeRun =
    visibleRuns.find((group) => group.runId === selectedRunId) ?? visibleRuns[0];
  const activeRunMetricIds = useMemo(
    () => (activeRun?.runId ? [activeRun.runId] : undefined),
    [activeRun?.runId],
  );
  const canLoadMore =
    status === "CanLoadMore" || status === "LoadingMore";
  const isLoadingSessions =
    status === "LoadingFirstPage" ||
    (rows.length === 0 &&
      (status === "LoadingMore" || (canLoadMore && autoPagingAllowed)));

  const selectedRow = (byRun ? activeRun?.rows : rows)
    ?.find((row) => row.id === selectedThreadId);

  const renderRow = (row: JourneySessionRow, selected = row.id === selectedThreadId) => (
    <SwarmSessionConversationRow
      key={row.id}
      row={row}
      goalLabel={row.journeyRefId ? goalLabels?.get(row.journeyRefId) : undefined}
      hostName={hostNames.get(row.hostId)}
      persona={personas.find((persona) => persona._id === row.personaRefId)}
      selected={selected}
      buttonRef={row.id === returnFocusId ? restoreSessionFocus : undefined}
      onSelect={() => {
        setSelectedRunId(row.journeyRunId ?? null);
        setSelectedThreadId(row.id);
      }}
    />
  );

  function restoreSessionFocus(element: HTMLElement | null) {
    if (!element) return;
    element.focus();
    setReturnFocusId(null);
  }

  function sessionTarget(row: JourneySessionRow): ProjectLinkTarget | null {
    const runId = swarmRunId ?? row.journeyRunId;
    if (!runId) return null;

    return {
      projectId: row.projectId,
      resourceType: "swarm session",
      resourceName: `${row.visitorDisplayName ?? row.personaLabel ?? "Swarm"} session`,
      path: buildSwarmPath(runId, { tab: "sessions", session: row.id }),
    };
  }

  // Older sessions can exist outside the Free plan's history window.
  const { isLimited } = useFreeHistoryAccess();
  const renderTranscript = (row: JourneySessionRow) => (
    <ShareUsageThreadDetail
      threadId={row.id}
      shareTarget={sessionTarget(row)}
      hideInternalScreenshotCalls
      promote={row.projectId ? { projectId: row.projectId, canPromote: true } : undefined}
      headerTitle="Transcript"
      headerLeading={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("size-8", (runIdSet || !byRun) && "lg:hidden")}
          aria-label="Back to sessions"
          title="Back to sessions"
          onClick={() => {
            setReturnFocusId(row.id);
            setSelectedThreadId(null);
          }}
        >
          <ArrowLeft aria-hidden />
        </Button>
      }
      renderMetrics={(judge) => {
        const runIds = runIdSet ? metricRunIds : row.journeyRunId ? [row.journeyRunId] : [];
        if (!runIds?.length) {
          return <SwarmSessionsMetricStripView metrics={null} inline judge={judge} />;
        }
        return (
          <ErrorBoundary
            fallback={
              <SwarmSessionsMetricStripView
                metrics={null}
                inline
                judge={judge}
                emptyMessage="Couldn't load run metrics. Refresh to try again."
              />
            }
          >
            <SwarmSessionsMetricStrip
              projectId={projectId}
              personaRefId={personaRefId}
              journeyRunIds={runIds}
              inline
              judge={judge}
            />
          </ErrorBoundary>
        );
      }}
    />
  );

  const emptyListCopy = hostFilter
    ? "No loaded sessions for this client"
    : runIdSet
    ? "No sessions for this swarm run yet"
    : filtered
    ? isLimited
      ? "No sessions for this persona in the last 7 days"
      : "No sessions for this persona yet"
    : isLimited
    ? "No swarm sessions in the last 7 days"
    : "No swarm sessions yet";

  const listCountLabel =
    isLoadingSessions
      ? <span role="status">Loading sessions…</span>
      : groupBy === "run" || groupBy === "goal"
        ? null
        : sessionCountLabel(rows.length, { canLoadMore });

  const activeFilterCount = Number(Boolean(personaRefId)) + Number(Boolean(hostFilter));
  const personaAndClientFilters = (
    <>
      <Select
        value={personaRefId ?? "all"}
        onValueChange={(value) =>
          onPersonaRefIdChange(value === "all" ? null : value)
        }
      >
        <SelectTrigger
          data-testid="swarms-sessions-persona-filter"
          className="w-full min-w-0"
          aria-label="Filter sessions by persona"
        >
          <SelectValue placeholder="Personas" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All personas</SelectItem>
          {personas.map((persona) => (
            <SelectItem key={persona._id} value={persona._id}>
              {persona.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hostOptions.length > 0 && (
        <Select
          value={hostFilter ?? "all"}
          onValueChange={(value) =>
            setHostFilter(value === "all" ? null : value)
          }
        >
          <SelectTrigger
            data-testid="swarms-sessions-host-filter"
            className="w-full min-w-0"
            aria-label="Filter sessions by client"
          >
            <SelectValue placeholder="Clients" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All clients</SelectItem>
            {hostOptions.map((host) => (
              <SelectItem key={host.hostId} value={host.hostId}>
                {host.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </>
  );

  if (runIdSet) {
    return (
      <ScopedSwarmSessions
        rows={rows}
        filters={personaAndClientFilters}
        activeFilterCount={activeFilterCount}
        loading={isLoadingSessions}
        canLoadMore={canLoadMore}
        emptyCopy={emptyListCopy}
        selectedThreadId={selectedThreadId}
        returnFocusId={returnFocusId}
        restoreFocus={restoreSessionFocus}
        searchText={(row) => [
          openingMessagePreview(row),
          row.conversation?.goal,
          row.journeyRefId && goalLabels?.get(row.journeyRefId),
          personas.find((persona) => persona._id === row.personaRefId)?.name,
          row.personaLabel,
          row.conversation?.clientName || hostNames.get(row.hostId),
        ].join(" ")}
        renderRow={renderRow}
        renderTranscript={renderTranscript}
      />
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-3 px-3 py-3 sm:px-5"
      data-testid="swarms-sessions-panel"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {byRun ? (
          <div className="relative min-w-40 flex-[1_1_12rem]">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Search session history"
              placeholder="Search session history"
              value={runSearch}
              onChange={(event) => {
                setRunSearch(event.target.value);
                setSelectedThreadId(null);
              }}
              className="h-9 bg-card pl-9"
            />
          </div>
        ) : (
          <div className="mr-auto text-sm font-semibold text-card-foreground">
            {listCountLabel ?? (
              <SwarmSessionsGroupCount
                groups={goalGroups}
                canLoadMore={canLoadMore}
                unit="goal"
              />
            )}
          </div>
        )}
        <Select
          value={groupBy}
          onValueChange={(value) => {
            if (
              value === "run" ||
              value === "goal" ||
              value === "session"
            ) {
              setGroupBy(value);
            }
          }}
        >
          <SelectTrigger
            data-testid="swarms-sessions-group-by"
            className="w-auto min-w-0 max-w-full"
            aria-label="Group sessions by"
          >
            <SelectValue placeholder="Group by sessions" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="session">By session</SelectItem>
            <SelectItem value="run">By run</SelectItem>
            <SelectItem value="goal">By goal</SelectItem>
          </SelectContent>
        </Select>
        <SwarmFilters activeCount={activeFilterCount}>{personaAndClientFilters}</SwarmFilters>
        {status === "CanLoadMore" && !autoPagingAllowed ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            data-testid="swarms-sessions-load-more"
            onClick={() => loadMore(DEFAULT_PAGE_SIZE)}
          >
            Load more
          </Button>
        ) : null}
      </div>
      {byRun && isLoadingSessions && (
        <span className="sr-only" role="status">Loading sessions…</span>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border lg:flex-row">
        <div
          className={cn(
            "h-48 max-h-[40%] min-h-0 shrink-0 overflow-hidden border-b lg:h-auto lg:max-h-none lg:w-[clamp(14rem,30%,24rem)] lg:border-r lg:border-b-0",
            selectedRow && "hidden lg:block",
          )}
        >
          {isLoadingSessions ? (
            <SwarmSessionListSkeleton grouped={groupBy !== "session"} />
          ) : byRun ? (
            <SwarmSessionsRunHistory
              groups={visibleRuns}
              activeGroup={activeRun}
              labelFor={labelForRun}
              personas={personas}
              hostNames={hostNames}
              onSelect={(group) => {
                setSelectedRunId(group.runId);
                setSelectedThreadId(null);
              }}
            />
          ) : groupBy === "goal" ? (
            <SwarmSessionsGroupedList
              groups={goalGroups}
              renderRow={renderRow}
              selectedThreadId={selectedThreadId}
              runLabels={goalLabels}
              groupUnit="goal"
            />
          ) : (
            <ScrollArea className="h-full">{rows.map((row) => renderRow(row))}</ScrollArea>
          )}
        </div>
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            byRun && !selectedRow && "max-lg:overflow-y-auto",
          )}
        >
          {byRun && activeRun && !isLoadingSessions && !selectedRow && (
            <header className="shrink-0 border-b px-4 py-3 sm:px-5">
              <h2 className="line-clamp-2 max-w-[68ch] break-words text-lg leading-snug font-semibold tracking-tight">
                {labelForRun(activeRun)}
              </h2>
            </header>
          )}
          {!selectedRow && (!byRun || activeRun?.runId) && (
            <ErrorBoundary fallback={null}>
              <SwarmSessionsMetricStrip
                projectId={projectId}
                personaRefId={personaRefId}
                journeyRunIds={byRun ? activeRunMetricIds : undefined}
                inline
              />
            </ErrorBoundary>
          )}
          <div
            className={cn(
              "min-h-0 flex-1 overflow-hidden",
              byRun && activeRun && !selectedRow && "max-lg:flex-none",
            )}
          >
              {isLoadingSessions ? (
                byRun ? <SwarmSessionListSkeleton grouped={false} /> : <SwarmSessionDetailSkeleton />
              ) : selectedRow ? (
                renderTranscript(selectedRow)
              ) : byRun && activeRun ? (
                <ScrollArea className="lg:h-full">
                  <section aria-label="Sessions in this run">
                    {activeRun.rows.map((row) => renderRow(row))}
                  </section>
                </ScrollArea>
              ) : (
                <div className="flex h-full items-center justify-center px-6">
                  <div className="text-center">
                    <MessageSquare className="mx-auto mb-2 h-8 w-8 text-muted-foreground/50" />
                    <p className="text-sm text-muted-foreground">
                      {byRun && search && rows.length > 0
                        ? "No matches. Try a different search."
                        : rows.length === 0
                          ? emptyListCopy
                          : "Select a session to view"}
                    </p>
                    {!filtered && rows.length === 0 ? (
                      <p className="mt-1 text-xs text-muted-foreground/70">
                        Run a goal to generate sessions, or filter by persona.
                      </p>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
        </div>
      </div>
    </div>
  );
}
