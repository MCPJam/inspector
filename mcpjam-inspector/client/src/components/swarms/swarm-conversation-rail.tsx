import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@/lib/utils";
import { JourneyHostLogoMark } from "./journey-host-logo";
import { SwarmPersonaPill } from "./swarm-persona-pill";
import { sessionStatusPresentation } from "./swarm-verdict-presentation";

export const conversationRailClass =
  "flex min-w-0 max-w-56 flex-[1_1_11.5rem] items-start gap-2 rounded-lg border bg-card px-2.5 py-2.5 text-card-foreground";

export const swarmRunStatusTone = {
  pending: "border-pending/30 bg-pending/15",
  running: "border-info/30 bg-info/15",
  succeeded: "border-border bg-muted",
  failed: "border-destructive/30 bg-destructive/15",
  rate_limited: "border-warning/40 bg-warning/25",
  canceled: "border-border bg-muted",
  stopped: "border-border bg-muted",
};

const gradeTone: Readonly<Partial<Record<string, string>>> = {
  "Goal met": "border-success/30 bg-success/15",
  "Goal not met": swarmRunStatusTone.rate_limited,
  "Grading failed": swarmRunStatusTone.rate_limited,
  "Grading unavailable": swarmRunStatusTone.succeeded,
  Inconclusive: swarmRunStatusTone.rate_limited,
  Grading: swarmRunStatusTone.running,
};

export function SwarmConversationRail({
  column,
  hostLabel,
  slot,
  selected,
  onSelect,
}: {
  column: { label: string; detail?: string };
  hostLabel: string;
  slot: {
    personaId: string;
    personaName: string;
    avatarShape?: number;
    avatarPalette?: number;
    sessionIndex: number;
    view: {
      outcome: Parameters<typeof sessionStatusPresentation>[0];
      verdict?: Parameters<typeof sessionStatusPresentation>[1];
      errorCode?: string | null;
    };
  };
  selected?: boolean;
  onSelect?: () => void;
}) {
  const { outcome, verdict, errorCode } = slot.view;
  const status = sessionStatusPresentation(outcome, verdict, errorCode);
  const { execution, executionLabel, grade, Icon } = status;
  const showGrade = execution === "succeeded" && grade && grade !== "Not graded";
  const Rail = onSelect ? "button" : "div";

  return (
    <Rail
      type={onSelect ? "button" : undefined}
      data-testid="new-swarm-running-session"
      data-outcome={outcome}
      data-goal-result={verdict?.verdict ?? "unknown"}
      aria-pressed={onSelect ? selected : undefined}
      aria-label={onSelect ? `Watch ${slot.personaName} on ${column.label} session ${slot.sessionIndex + 1}. ${status.label}` : undefined}
      title={slot.personaName}
      onClick={onSelect}
      className={cn(
        conversationRailClass,
        "text-left",
        onSelect && "hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring",
        selected && "bg-muted ring-1 ring-primary",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
        <SwarmPersonaPill
          name={slot.personaName}
          persona={{
            _id: slot.personaId,
            name: slot.personaName,
            avatarShape: slot.avatarShape,
            avatarPalette: slot.avatarPalette,
          }}
        />
        <Badge variant="outline" className="h-6 min-w-0 max-w-full gap-1 rounded-full font-normal">
          <JourneyHostLogoMark label={hostLabel} />
          <span className="truncate">{column.label}</span>
        </Badge>
        {column.detail && (
          <span
            className="max-w-full truncate text-[11px] text-muted-foreground"
            data-testid="new-swarm-running-column-model"
            title={column.detail}
          >
            {column.detail}
          </span>
        )}
        <span className="mt-1 flex w-full flex-wrap items-end justify-between gap-x-2 gap-y-1">
          <Badge
            variant="outline"
            className={cn(
              "gap-1 font-normal",
              (showGrade && gradeTone[grade]) || swarmRunStatusTone[execution],
            )}
          >
            {execution === "running" && (
              <Icon aria-hidden className="motion-safe:animate-spin" />
            )}
            {showGrade ? grade : executionLabel}
          </Badge>
          <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
            Attempt {slot.sessionIndex + 1}
          </span>
        </span>
      </span>
    </Rail>
  );
}
