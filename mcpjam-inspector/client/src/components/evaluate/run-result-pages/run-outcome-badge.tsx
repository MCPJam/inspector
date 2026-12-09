import { Badge } from "@mcpjam/design-system/badge";
import {
  Check,
  CircleAlert,
  CircleMinus,
  Clock3,
  LoaderCircle,
  LogOut,
} from "lucide-react";
import { outcomeLabel } from "./outcome";

const neutral = "border-border bg-muted/40";
const failed =
  "border-destructive/35 bg-destructive/10 [&>svg]:text-destructive";
const pending = "border-pending/35 bg-pending/10 [&>svg]:text-pending";
const inProgress = { icon: LoaderCircle, tone: pending };
const needsAttention = { icon: CircleAlert, tone: failed };
const inactive = { icon: CircleMinus, tone: neutral };

const appearance: Record<string, typeof inactive> = {
  passed: { icon: Check, tone: neutral },
  failed: needsAttention,
  timed_out: needsAttention,
  setup_failed: needsAttention,
  running: inProgress,
  pending: inProgress,
  queued: { icon: Clock3, tone: neutral },
  left_recording: {
    icon: LogOut,
    tone: "border-warning/35 bg-warning/10 [&>svg]:text-warning",
  },
};

export function RunOutcomeBadge({ result }: { result: string }) {
  const { icon: Icon, tone } = appearance[result] ?? inactive;
  return (
    <Badge variant="outline" className={tone} data-result={result}>
      <Icon aria-hidden />
      {outcomeLabel(result)}
    </Badge>
  );
}
