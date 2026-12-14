import { useState, type ReactNode } from "react";
import { ArrowDownUp, Search } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { Input } from "@mcpjam/design-system/input";
import type { JourneySessionRow } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { SwarmFilters } from "./swarm-filters";
import { SwarmSessionDetailSkeleton, SwarmSessionListSkeleton } from "./swarm-sessions-skeleton";

export function ScopedSwarmSessions({
  rows,
  filters,
  activeFilterCount,
  loading,
  canLoadMore,
  emptyCopy,
  selectedThreadId,
  returnFocusId,
  restoreFocus,
  searchText,
  renderRow,
  renderTranscript,
}: {
  rows: JourneySessionRow[];
  filters: ReactNode;
  activeFilterCount: number;
  loading: boolean;
  canLoadMore: boolean;
  emptyCopy: string;
  selectedThreadId: string | null;
  returnFocusId: string | null;
  restoreFocus: (element: HTMLElement | null) => void;
  searchText: (row: JourneySessionRow) => string;
  renderRow: (row: JourneySessionRow, selected: boolean) => ReactNode;
  renderTranscript: (row: JourneySessionRow) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("newest");
  const search = query.trim().toLowerCase();
  const visibleRows = rows
    .filter((row) => !search || searchText(row).toLowerCase().includes(search))
    .sort((a, b) => sort === "oldest" ? a.startedAt - b.startedAt : b.startedAt - a.startedAt);
  const selectedRow = rows.find((row) => row.id === selectedThreadId);
  const focusSearch = returnFocusId && !visibleRows.some((row) => row.id === returnFocusId);
  const count = visibleRows.length;
  const countLabel = loading
    ? "Loading sessions…"
    : `${count}${canLoadMore ? "+" : ""} ${count === 1 && !canLoadMore ? "session" : "sessions"}`;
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
            ref={focusSearch ? restoreFocus : undefined}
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
        <SwarmFilters activeCount={activeFilterCount}>{filters}</SwarmFilters>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border">
        <section
          aria-label="Session history"
          className={cn(
            "min-h-0 w-full min-w-0 overflow-y-auto bg-card lg:w-[clamp(20rem,40%,35rem)] lg:shrink-0 lg:border-r",
            selectedRow && "max-lg:hidden",
          )}
        >
          <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b px-4 py-3">
            <h2 className="text-sm font-semibold">Session history</h2>
            <span role={loading ? "status" : undefined} className="text-xs text-muted-foreground">
              {countLabel}
            </span>
          </header>
          {loading ? (
            <SwarmSessionListSkeleton grouped={false} />
          ) : visibleRows.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              {emptyLabel}
            </p>
          ) : (
            visibleRows.map((row) => renderRow(row, row.id === selectedThreadId))
          )}
        </section>
        <div className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          !selectedRow && "max-lg:hidden",
        )}>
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
