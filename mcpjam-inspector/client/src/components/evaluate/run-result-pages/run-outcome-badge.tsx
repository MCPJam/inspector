import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@mcpjam/design-system/cn";
import { Check, CircleAlert, CircleMinus, Clock3, LoaderCircle, LogOut } from "lucide-react";
import { outcomeLabel } from "./outcome";

const neutral = "border-border bg-muted/40";
const failed =
  "border-destructive/35 bg-destructive/10 [&>svg]:text-destructive";
const needsAttention = { icon: CircleAlert, tone: failed };
const inactive = { icon: CircleMinus, tone: neutral };
export const IN_FLIGHT_BADGE_TONE =
  "border-info/25 bg-info/10 text-[color:color-mix(in_oklab,var(--info)_40%,var(--card-foreground))] motion-safe:[&>svg]:animate-spin";
const inFlight = { icon: LoaderCircle, tone: IN_FLIGHT_BADGE_TONE };

const appearance: Record<string, typeof inactive> = {
  passed: { icon: Check, tone: neutral },
  failed: needsAttention,
  timed_out: needsAttention,
  setup_failed: needsAttention,
  running: inFlight,
  pending: inFlight,
  queued: { icon: Clock3, tone: neutral },
  left_recording: {
    icon: LogOut,
    tone: "border-warning/35 bg-warning/10 [&>svg]:text-warning",
  },
};

export function RunOutcomeBadge({ result, size, failureCount }: {
  result: string;
  size?: "header";
  failureCount?: number;
}) {
  const { icon: Icon, tone } = appearance[result] ?? inactive;
  return (
    <Badge
      variant="outline"
      className={cn(
        tone,
        size === "header" && "gap-1.5 py-1 text-sm [&>svg]:size-3.5",
      )}
      data-result={result}
    >
      <Icon aria-hidden />
      {result === "failed" && failureCount ? `${failureCount} failed` : outcomeLabel(result)}
    </Badge>
  );
}
