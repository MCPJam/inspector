import { useState, type ReactNode } from "react";
import { ArrowDownUp, ArrowLeft, ListFilter, Search } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { Input } from "@mcpjam/design-system/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { sessionCountLabel } from "@/components/connection/share-usage/session-list-format";
import { groupSwarmSessionsByGoal, type JourneySessionRow } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { SwarmSessionsGroupedList } from "./SwarmSessionsGroupedList";
import { SwarmSessionDetailSkeleton, SwarmSessionListSkeleton } from "./swarm-sessions-skeleton";

export function ScopedSwarmSessions({
  rows,
  filters,
  activeFilterCount,
  goalLabels,
  groupedByGoal,
  onGroupByGoalChange,
  loading,
  canLoadMore,
  emptyCopy,
  selectedThreadId,
  onBack,
  searchText,
  renderRow,
  renderTranscript,
}: {
  rows: JourneySessionRow[];
  filters: ReactNode;
  activeFilterCount: number;
  goalLabels?: ReadonlyMap<string, string>;
  groupedByGoal: boolean;
  onGroupByGoalChange: (grouped: boolean) => void;
  loading: boolean;
  canLoadMore: boolean;
  emptyCopy: string;
  selectedThreadId: string | null;
  onBack: () => void;
  searchText: (row: JourneySessionRow) => string;
  renderRow: (row: JourneySessionRow, selected: boolean) => ReactNode;
  renderTranscript: (row: JourneySessionRow) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("newest");
  const search = query.trim().toLowerCase();
  const compareStart = (a: JourneySessionRow, b: JourneySessionRow) =>
    sort === "oldest" ? a.startedAt - b.startedAt : b.startedAt - a.startedAt;
  const visibleRows = rows
    .filter((row) => !search || searchText(row).toLowerCase().includes(search))
    .sort(compareStart);
  const goalGroups = groupedByGoal
    ? groupSwarmSessionsByGoal(visibleRows)
        .map((group) => ({ ...group, rows: group.rows.sort(compareStart) }))
        .sort((a, b) => compareStart(a.rows[0], b.rows[0]))
    : null;
  const canGroupByGoal = new Set(rows.map((row) => row.journeyRefId)).size > 1;
  const selectedRow = visibleRows.find((row) => row.id === selectedThreadId);
  const countLabel = loading
    ? "Loading sessions…"
    : sessionCountLabel(visibleRows.length, { canLoadMore });
  const emptyLabel =
    search && rows.length ? "No loaded sessions match your search" : emptyCopy;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 px-3 py-3 sm:px-5" data-testid="swarms-sessions-panel">
      <div className={cn(
        "flex shrink-0 flex-wrap items-center gap-2",
        selectedRow && "max-lg:hidden",
      )}>
        <div className="relative min-w-40 flex-[1_1_16rem]">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 bg-card pl-9"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" aria-label={sort === "newest" ? "Sort: Newest first" : "Sort: Oldest first"}>
              <ArrowDownUp aria-hidden />
              {sort === "newest" ? "Newest" : "Oldest"}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="shadow-none">
            <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
              <DropdownMenuRadioItem value="newest">Newest first</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="oldest">Oldest first</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline">
              <ListFilter aria-hidden />
              Filters
              {activeFilterCount > 0 && (
                <span className="tabular-nums">{activeFilterCount}</span>
              )}
            </Button>
          </PopoverTrigger>
            <PopoverContent align="end" className="grid w-64 gap-2 bg-card p-3 text-card-foreground shadow-none">
            {filters}
          </PopoverContent>
        </Popover>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border">
        <section
          aria-label="Session history"
          className={cn(
            "min-h-0 w-full min-w-0 overflow-y-auto bg-card lg:w-[clamp(20rem,40%,35rem)] lg:shrink-0 lg:border-r",
            selectedRow && "max-lg:hidden",
          )}
        >
          <header className="border-b px-4 pt-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
              <h2 className="text-sm font-semibold">Session history</h2>
              <div className="flex items-center gap-2">
                <span role={loading ? "status" : undefined} className="text-xs text-muted-foreground">
                  {countLabel}
                </span>
                {(canGroupByGoal || groupedByGoal) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={groupedByGoal}
                    onClick={() => onGroupByGoalChange(!groupedByGoal)}
                  >
                    Group by goal
                  </Button>
                )}
              </div>
            </div>
          </header>
          {loading ? (
            <SwarmSessionListSkeleton grouped={false} />
          ) : visibleRows.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              {emptyLabel}
            </p>
          ) : goalGroups ? (
            <SwarmSessionsGroupedList
              groups={goalGroups}
              groupUnit="goal"
              runLabels={goalLabels}
              selectedThreadId={selectedThreadId}
              searchQuery={search}
              renderRow={(row) => renderRow(row, row.id === selectedThreadId)}
              embedded
            />
          ) : (
            visibleRows.map((row) => renderRow(row, row.id === selectedThreadId))
          )}
        </section>
        <div className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          !selectedRow && "max-lg:hidden",
        )}>
          {selectedRow && (
            <div className="shrink-0 border-b px-3 py-1 lg:hidden">
              <Button type="button" variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft aria-hidden />
                Back to sessions
              </Button>
            </div>
          )}
          {loading ? (
            <SwarmSessionDetailSkeleton />
          ) : selectedRow ? (
            renderTranscript(selectedRow)
          ) : (
            <p className="m-auto p-4 text-sm text-muted-foreground">Select a session to view</p>
          )}
        </div>
      </div>
    </div>
  );
}
