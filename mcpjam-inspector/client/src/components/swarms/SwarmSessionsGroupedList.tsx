import * as React from "react";
import { ChevronDown } from "lucide-react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { Popover, PopoverContent, PopoverTrigger } from "@mcpjam/design-system/popover";
import { ScrollArea } from "@mcpjam/design-system/scroll-area";
import { formatJourneyRelativeTime } from "@/components/swarms/journey-run-format";
import type { JourneySessionRow, SwarmSessionRunGroup } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { SWARM_QUERIES } from "@/lib/swarm-api";

interface SwarmSessionsGroupedListProps {
  groups: SwarmSessionRunGroup[];
  renderRow: (row: JourneySessionRow) => React.ReactNode;
  selectedThreadId: string | null;
  /**
   * Human labels for group keys this session knows — create-flow / detail
   * supply them. Fresh page loads fall back to a short id suffix.
   */
  runLabels?: ReadonlyMap<string, string>;
  /** "run" | "goal" | "session" — drives ungrouped/fallback copy and test ids. */
  groupUnit?: "run" | "goal" | "session";
}

export const savedGoalQuery = makeFunctionReference<
  "query",
  { projectId: string; journeyRefId: string },
  { name?: string; goal: string } | null
>(SWARM_QUERIES.getJourney);

function groupLabel(
  group: SwarmSessionRunGroup,
  runLabels: ReadonlyMap<string, string> | undefined,
  groupUnit: "run" | "goal" | "session",
  savedGoal?: string,
): string {
  if (!group.runId) return "Ungrouped sessions";
  if (groupUnit === "session") {
    const start = Math.min(...group.rows.map(row => row.runStartedAt ?? row.startedAt));
    return `${group.rows[0].swarmName || "Session"} · ${new Date(start).toLocaleString()}`;
  }
  const known = runLabels?.get(group.runId);
  if (known) return known;
  if (groupUnit === "goal") return savedGoal || "Goal";
  return `Run ${group.runId.slice(-6)}`;
}

function groupTestId(
  group: SwarmSessionRunGroup,
  groupUnit: "run" | "goal" | "session",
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
}: {
  group: SwarmSessionRunGroup;
  defaultOpen: boolean;
  groupUnit: "run" | "goal" | "session";
  runLabels?: ReadonlyMap<string, string>;
  renderRow: SwarmSessionsGroupedListProps["renderRow"];
  selectedThreadId: string | null;
}) {
  const runs = new Set(group.rows.map(row => row.journeyRunId).filter(Boolean)).size;
  const sessionLabel = groupUnit === "session"
    ? `${runs} run${runs === 1 ? "" : "s"} · ${group.rows.length} conversation${group.rows.length === 1 ? "" : "s"}`
    : `${group.rows.length} session${
    group.rows.length === 1 ? "" : "s"
  }`;
  const sectionTestId = groupTestId(group, groupUnit);
  const projectId = group.rows[0]?.projectId;
  const savedLabel = group.runId ? runLabels?.get(group.runId) : undefined;
  const goal = useQuery(
    savedGoalQuery,
    groupUnit === "goal" && !savedLabel && projectId && group.runId
      ? { projectId, journeyRefId: group.runId }
      : "skip",
  );
  const holdsSelection =
    selectedThreadId !== null &&
    group.rows.some((row) => row.id === selectedThreadId);

  const label = groupLabel(
    group,
    runLabels,
    groupUnit,
    goal?.name?.trim() || goal?.goal.trim(),
  );
  const titleId = React.useId();
  const metadataId = React.useId();
  const [titleOverflows, setTitleOverflows] = React.useState(false);
  const [open, setOpen] = React.useState(defaultOpen || holdsSelection);
  const observeTitle = React.useCallback((title: HTMLSpanElement | null) => {
    if (!title) return;
    const measure = () =>
      setTitleOverflows(title.scrollHeight > title.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    return () => observer.disconnect();
  }, []);

  // A deep-linked session can live in any group, and its row may only arrive
  // with a later page — open the group that holds the selection whenever that
  // becomes true, so the list never hides the session the detail pane shows.
  React.useEffect(() => {
    if (holdsSelection) setOpen(true);
  }, [holdsSelection]);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <section
        className="overflow-hidden"
        data-testid={sectionTestId}
      >
        <header
          className={cn(
            "relative bg-muted has-[[data-slot=collapsible-trigger]:hover]:bg-accent",
            open && "border-b border-border",
          )}
        >
          <CollapsibleTrigger
            aria-labelledby={`${titleId} ${metadataId}`}
            className="group/trigger flex w-full items-start gap-2 px-3 pt-1.5 text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring/40 focus-visible:after:ring-inset"
            data-testid={`${sectionTestId}-trigger`}
          >
            <ChevronDown
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=closed]/trigger:-rotate-90"
            />
            <span
              key={label}
              ref={observeTitle}
              id={titleId}
              className="line-clamp-2 min-w-0 flex-1 wrap-anywhere text-[13px] font-semibold leading-5 text-card-foreground"
            >
              {label}
            </span>
          </CollapsibleTrigger>
          <div className="px-3 pb-1.5 pl-[2.125rem]">
            {titleOverflows && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button type="button" variant="link" size="sm" className="relative h-7 px-0">
                    {groupUnit === "session" ? "View full session name" : groupUnit === "goal" ? "View full goal" : "View full run name"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  aria-label={groupUnit === "goal" ? "Goal" : "Run name"}
                  align="start"
                  sideOffset={22}
                  className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-2rem))] overflow-auto wrap-anywhere text-sm shadow-none"
                >
                  {label}
                </PopoverContent>
              </Popover>
            )}
            <p id={metadataId} className="text-[10px] leading-4 text-muted-foreground">
              <span>{sessionLabel}</span>
              {" · "}
              <time dateTime={new Date(group.latestActivityAt).toISOString()}>
                {formatJourneyRelativeTime(group.latestActivityAt)}
              </time>
            </p>
          </div>
        </header>
        <CollapsibleContent
          className={cn(
            "overflow-hidden transition-[opacity] duration-200",
            "data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0",
          )}
          data-testid={`${sectionTestId}-content`}
        >
          {group.rows.map((row) => (
            <React.Fragment key={row.id}>{renderRow(row)}</React.Fragment>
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
}: SwarmSessionsGroupedListProps) {
  return (
    <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]>div]:block!">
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
          />
        ))}
      </div>
    </ScrollArea>
  );
}

export function SwarmSessionsGroupCount({
  groups,
  canLoadMore,
  unit = "run",
}: {
  groups: SwarmSessionRunGroup[];
  canLoadMore: boolean;
  unit?: "run" | "goal" | "session";
}) {
  const sessionCount = groups.reduce(
    (total, group) => total + group.rows.length,
    0,
  );
  const unitLabel = unit;
  return (
    <span className="truncate">
      {groups.length}
      {canLoadMore ? "+" : ""} {unitLabel}
      {groups.length === 1 ? "" : "s"} ·{" "}
      {sessionCount}
      {canLoadMore ? "+" : ""} total {unit === "session" ? "conversation" : "session"}{sessionCount === 1 ? "" : "s"}
    </span>
  );
}
