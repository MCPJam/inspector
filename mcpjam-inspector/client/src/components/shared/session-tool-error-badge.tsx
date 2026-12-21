import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@/lib/utils";
import { sessionMetricError, sessionMetricSuccess } from "./session-metric-tones";

export function SessionToolErrorBadge({ count, total }: { count: number; total: number }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-auto max-w-full whitespace-normal border-transparent px-1.5 text-[10px]",
        count > 0 ? `bg-destructive/15 ${sessionMetricError}` : `bg-success/15 ${sessionMetricSuccess}`,
      )}
    >
      {count === 0 ? "No errors" : `${count}/${total} ${total === 1 ? "call" : "calls"} failed`}
    </Badge>
  );
}
