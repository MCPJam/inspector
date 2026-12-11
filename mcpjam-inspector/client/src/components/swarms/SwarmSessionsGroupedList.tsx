import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { ScrollArea } from "@mcpjam/design-system/scroll-area";
import { formatJourneyRelativeTime } from "@/components/swarms/journey-run-format";
import type { JourneySessionRow, SwarmSessionRunGroup } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";

interface SwarmSessionsGroupedListProps {
  groups: SwarmSessionRunGroup[];
  renderRow: (row: JourneySessionRow) => ReactNode;
  selectedThreadId: string | null;
  /**
   * Human labels for group keys this session knows — create-flow / detail
   * supply them. Fresh page loads fall back to a short id suffix.
   */
  runLabels?: ReadonlyMap<string, string>;
  /** "run" | "goal" — drives ungrouped/fallback copy and test ids. */
  groupUnit?: "run" | "goal";
  /** The surrounding pane already scrolls through the heading and list. */
  embedded?: boolean;
  searchQuery?: string;
}

function groupLabel(
  group: SwarmSessionRunGroup,
  runLabels: ReadonlyMap<string, string> | undefined,
  groupUnit: "run" | "goal",
): string {
  if (!group.runId) return "Ungrouped conversations";
  const known = runLabels?.get(group.runId);
  if (known) return known;
  const prefix = groupUnit === "goal" ? "Goal" : "Run";
  return `${prefix} ${group.runId.slice(-6)}`;
}

function groupTestId(
  group: SwarmSessionRunGroup,
  groupUnit: "run" | "goal",
): string {
  return group.runId
    ? `swarm-${groupUnit}-group-${group.runId}`
    : `swarm-${groupUnit}-group-ungrouped`;
}

function SwarmSessionGroupSection({
  group,
  defaultOpen,
  groupUnit,
  runLabels,
  renderRow,
  selectedThreadId,
  searchQuery,
}: {
  group: SwarmSessionRunGroup;
  defaultOpen: boolean;
  groupUnit: "run" | "goal";
  runLabels?: ReadonlyMap<string, string>;
  renderRow: SwarmSessionsGroupedListProps["renderRow"];
  selectedThreadId: string | null;
  searchQuery?: string;
}) {
  const sessionLabel = `${group.rows.length} session${
    group.rows.length === 1 ? "" : "s"
  }`;
  const sectionTestId = groupTestId(group, groupUnit);
  const holdsSelection =
    selectedThreadId !== null &&
    group.rows.some((row) => row.id === selectedThreadId);

  const [open, setOpen] = useState(
    defaultOpen || holdsSelection || Boolean(searchQuery),
  );
  // A deep-linked session can live in any group, and its row may only arrive
  // with a later page — open the group that holds the selection whenever that
  // becomes true. Reveal matching conversations when the search changes too.
  useEffect(() => {
    if (holdsSelection || searchQuery) setOpen(true);
  }, [holdsSelection, searchQuery]);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <section
        className="overflow-hidden"
        data-testid={sectionTestId}
      >
        <CollapsibleTrigger
          className={cn(
            "group/trigger flex w-full items-center gap-2 border-b border-transparent px-3 py-1.5 text-left transition-colors",
            "bg-muted hover:bg-accent",
            "data-[state=open]:border-border",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
          )}
          data-testid={`${sectionTestId}-trigger`}
        >
          <ChevronDown
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=closed]/trigger:-rotate-90"
          />
          <p className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-5 text-card-foreground">
            {groupLabel(group, runLabels, groupUnit)}
          </p>
          <p className="shrink-0 text-[10px] leading-none text-muted-foreground">
            <span>{sessionLabel}</span>
            <span>
              {" · "}
              {formatJourneyRelativeTime(group.latestActivityAt)}
            </span>
          </p>
        </CollapsibleTrigger>
        <CollapsibleContent
          className={cn(
            "overflow-hidden transition-[opacity] duration-200",
            "data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0",
          )}
          data-testid={`${sectionTestId}-content`}
        >
          {group.rows.map((row) => (
            <Fragment key={row.id}>{renderRow(row)}</Fragment>
          ))}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

export function SwarmSessionsGroupedList({
  groups,
  renderRow,
  selectedThreadId,
  runLabels,
  groupUnit = "run",
  embedded = false,
  searchQuery,
}: SwarmSessionsGroupedListProps) {
  const list = (
    <div
      className="flex flex-col gap-1"
      data-testid="swarm-sessions-grouped-list"
    >
      {groups.map((group, index) => (
        <SwarmSessionGroupSection
          key={group.runId ?? "ungrouped"}
          group={group}
          defaultOpen={index === 0}
          groupUnit={groupUnit}
          runLabels={runLabels}
          renderRow={renderRow}
          selectedThreadId={selectedThreadId}
          searchQuery={searchQuery}
        />
      ))}
    </div>
  );
  return embedded ? list : <ScrollArea className="h-full">{list}</ScrollArea>;
}

export function SwarmSessionsGroupCount({
  groups,
  canLoadMore,
  unit = "run",
}: {
  groups: SwarmSessionRunGroup[];
  canLoadMore: boolean;
  unit?: "run" | "goal";
}) {
  const sessionCount = groups.reduce(
    (total, group) => total + group.rows.length,
    0,
  );
  const unitLabel = unit === "goal" ? "goal" : "run";
  return (
    <span className="truncate">
      {groups.length}
      {canLoadMore ? "+" : ""} {unitLabel}
      {groups.length === 1 ? "" : "s"} ·{" "}
      {sessionCount}
      {canLoadMore ? "+" : ""} total session{sessionCount === 1 ? "" : "s"}
    </span>
  );
}
