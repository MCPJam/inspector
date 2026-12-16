import { Badge } from "@mcpjam/design-system/badge";
import { useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import type { Ref } from "react";
import { modelLabelForSession } from "@/components/connection/share-usage/session-client-model";
import type { JourneySessionRow } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { savedGoalQuery } from "./SwarmSessionsGroupedList";
import { JourneyHostLogoMark } from "./journey-host-logo";
import { SwarmModelPill } from "./swarm-model-pill";
import { SwarmPersonaPill, type SwarmPersonaIdentity } from "./swarm-persona-pill";

const startTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "medium",
});

export function openingMessagePreview(row: JourneySessionRow) {
  return row.firstMessagePreview?.replace(/\s+/g, " ").trim();
}

export function SwarmSessionConversationRow({
  row,
  showRun,
  goalLabel,
  hostName,
  persona,
  selected,
  buttonRef,
  onSelect,
}: {
  row: JourneySessionRow;
  showRun?: boolean;
  goalLabel?: string;
  hostName?: string;
  persona?: SwarmPersonaIdentity;
  selected: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
}) {
  const title = openingMessagePreview(row) || row.conversation?.goal.trim() || goalLabel;
  const savedGoal = useQuery(
    savedGoalQuery,
    !title && row.projectId && row.journeyRefId
      ? { projectId: row.projectId, journeyRefId: row.journeyRefId }
      : "skip",
  );
  const personaName =
    persona?.name ?? row.personaLabel ?? row.visitorDisplayName ?? "Unknown persona";
  const clientName = row.conversation?.clientName || hostName || "Unknown client";
  const modelLabel = modelLabelForSession(row.modelId || row.conversation?.modelId);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 border-b px-4 py-3.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5",
        selected ? "bg-accent" : "hover:bg-muted/50",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="line-clamp-2 max-w-[68ch] break-words text-sm leading-relaxed font-medium text-card-foreground">
          {title || savedGoal?.name?.trim() || savedGoal?.goal.trim() || "Swarm session"}
        </span>
        <time
          className="text-xs text-muted-foreground"
          dateTime={new Date(row.startedAt).toISOString()}
        >
          {startTime.format(row.startedAt)}
          {showRun && row.journeyRunId && ` · Run ${row.journeyRunId.slice(-6)}`}
        </time>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <SwarmPersonaPill name={personaName} persona={persona} />
          <Badge variant="outline" className="h-6 min-w-0 gap-1 rounded-full bg-popover font-normal text-popover-foreground">
            <JourneyHostLogoMark label={clientName} hostStyle={row.conversation?.hostStyle} />
            <span className="min-w-0 truncate">{clientName}</span>
          </Badge>
          {modelLabel && <SwarmModelPill label={modelLabel} />}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
