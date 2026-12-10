import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@/lib/utils";
import { JourneyHostLogoMark } from "./journey-host-logo";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";
import { sessionStatusPresentation } from "./swarm-verdict-presentation";

export const conversationRailClass =
  "flex min-w-0 max-w-56 flex-[1_1_11.5rem] items-start gap-2 rounded-lg border border-l-[3px] bg-card px-2.5 py-2.5 text-card-foreground";

const railTone = {
  pending: "border-l-border",
  running: "border-l-primary",
  succeeded: "border-l-border",
  failed: "border-l-destructive",
  rate_limited: "border-l-warning",
  canceled: "border-l-border",
  stopped: "border-l-border",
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
  const avatarState =
    execution === "running" || outcome === "queued"
      ? "running"
      : execution === "failed"
        ? "error"
        : "idle";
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
        railTone[execution],
        selected && "bg-muted ring-1 ring-primary",
      )}
    >
      <PersonaPixelAvatar
        seed={slot.personaId}
        shapeIndex={slot.avatarShape}
        paletteIndex={slot.avatarPalette}
        size="sm"
        state={avatarState}
      />
      <span className="min-w-0 flex-1 space-y-1.5">
        <span className="block truncate text-xs font-semibold">{slot.personaName}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex min-w-0 items-center gap-1 text-xs font-medium">
            <JourneyHostLogoMark label={hostLabel} />
            <span className="truncate">{column.label}</span>
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            #{slot.sessionIndex + 1}
          </span>
        </span>
        {column.detail && (
          <span
            className="block truncate text-[11px] text-muted-foreground"
            data-testid="new-swarm-running-column-model"
            title={column.detail}
          >
            {column.detail}
          </span>
        )}
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Icon
              aria-hidden
              className={cn(
                "size-3 shrink-0",
                execution === "running" && "motion-safe:animate-spin",
              )}
            />
            {executionLabel}
          </span>
          {grade && (
            <Badge variant="outline" className="font-normal">{grade}</Badge>
          )}
        </span>
      </span>
    </Rail>
  );
}
