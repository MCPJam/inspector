import { Loader2 } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import type { ReportStatusView } from "./report-status";

export type ReportBadgeTone =
  "neutral" | "pending" | "success" | "warning" | "danger";

/** A report's status in the list and the report header. */
export function ReportStatusBadge({ status }: { status: ReportStatusView }) {
  return (
    <Badge tone={status.tone} data-testid="report-status">
      {status.busy ? (
        <Loader2
          className="animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      ) : null}
      {status.label}
    </Badge>
  );
}
