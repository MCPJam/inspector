import type { ReactNode } from "react";
import { AlertTriangle, CircleAlert } from "lucide-react";
import { Alert } from "@mcpjam/design-system/alert";
import { cn } from "@mcpjam/design-system/cn";

/**
 * A Set up run notice with one recovery action. Dependencies that share a
 * prerequisite can use the same notice.
 */
export function PreflightNotice({
  children,
  action,
  className,
  tone = "warning",
}: {
  children: ReactNode;
  action?: ReactNode;
  className?: string;
  tone?: "error" | "warning";
}) {
  const Icon = tone === "error" ? CircleAlert : AlertTriangle;
  return (
    <Alert
      data-testid="preflight-notice"
      layout="detailed"
      tone={tone}
      role="group"
      className={cn("text-sm text-foreground", className)}
    >
      <Icon data-slot="alert-icon" aria-hidden="true" />
      <div className="col-start-2 flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48 space-y-1 wrap-anywhere">
          {children}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </Alert>
  );
}
