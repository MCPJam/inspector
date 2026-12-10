import { useState } from "react";
import { Input } from "@mcpjam/design-system/input";
import { ScrollArea } from "@mcpjam/design-system/scroll-area";
import type { SwarmSessionRunGroup } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { formatSwarmAbsoluteTime } from "./journey-run-format";

export function swarmSessionRunLabel(
  group: SwarmSessionRunGroup,
  runLabels?: ReadonlyMap<string, string>,
  goalLabels?: ReadonlyMap<string, string>,
) {
  if (!group.runId) return "Ungrouped sessions";
  const row = group.rows[0];
  return (
    runLabels?.get(group.runId) ||
    row?.conversation?.goal.trim() ||
    (row?.journeyRefId && goalLabels?.get(row.journeyRefId)) ||
    `Run ${group.runId.slice(-6)}`
  );
}

export function SwarmSessionsRunHistory({
  groups,
  activeGroup,
  labelFor,
  onSelect,
}: {
  groups: SwarmSessionRunGroup[];
  activeGroup?: SwarmSessionRunGroup;
  labelFor: (group: SwarmSessionRunGroup) => string;
  onSelect: (group: SwarmSessionRunGroup) => void;
}) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const results = groups.filter((group) =>
    labelFor(group).toLowerCase().includes(search),
  );

  return (
    <aside aria-label="Run history" className="flex h-full min-h-0 flex-col bg-card">
      <div className="space-y-2 border-b px-4 py-3">
        <h2 className="text-sm font-semibold">Run history</h2>
        <Input
          aria-label="Search loaded runs"
          placeholder="Search loaded runs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
        {results.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            {search ? "No matching runs" : "No runs with sessions"}
          </p>
        )}
        {results.map((group) => {
          const selected = group === activeGroup;
          return (
            <button
              key={group.runId ?? "ungrouped"}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(group)}
              className={cn(
                "flex w-full min-w-0 flex-col gap-1 border-b border-l-2 px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                selected
                  ? "border-l-primary bg-muted"
                  : "border-l-transparent hover:bg-muted/50",
              )}
            >
              <span className="line-clamp-2 text-sm font-medium break-words">
                {labelFor(group)}
              </span>
              <span className="text-xs text-muted-foreground">
                {formatSwarmAbsoluteTime(group.latestActivityAt)}
              </span>
            </button>
          );
        })}
      </ScrollArea>
    </aside>
  );
}
