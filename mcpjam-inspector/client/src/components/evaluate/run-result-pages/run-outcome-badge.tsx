import { Badge } from "@mcpjam/design-system/badge";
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
  stopped: {
    icon: CircleMinus,
    tone: "border-warning/35 bg-warning/10 [&>svg]:text-warning",
  },
  left_recording: {
    icon: LogOut,
    tone: "border-warning/35 bg-warning/10 [&>svg]:text-warning",
  },
};

export function RunOutcomeBadge({
  result,
  failureCount,
  stoppedCount,
}: {
  result: string;
  failureCount?: number;
  stoppedCount?: number;
}) {
  const { icon: Icon, tone } = appearance[result] ?? inactive;
  return (
    <Badge
      variant="outline"
      className={tone}
      data-result={result}
    >
      <Icon aria-hidden />
      {result === "failed" && failureCount
        ? `${failureCount} failed`
        : result === "stopped" && stoppedCount
          ? `${stoppedCount} stopped`
          : outcomeLabel(result)}
    </Badge>
  );
}
