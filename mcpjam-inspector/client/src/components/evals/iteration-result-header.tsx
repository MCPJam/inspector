import type { ReactNode } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@mcpjam/design-system/cn";
import { ChevronDown } from "lucide-react";
import { CopyValueButton } from "@/components/connection/shared/CopyValueButton";
import { formatRelativeTime, formatRunId } from "./helpers";
import { outcomeLabel } from "./iteration-outcome";

export function IterationResultHeader({
  title,
  result,
  resultLabel,
  clientName,
  clientLogo,
  model,
  timestamp,
  iterationId,
  details,
  actions,
  density = "page",
}: {
  title: ReactNode;
  result: string;
  resultLabel?: string;
  clientName?: string;
  clientLogo?: string;
  model?: string;
  timestamp?: number;
  iterationId: string;
  details?: ReactNode;
  actions?: ReactNode;
  density?: "page" | "compact";
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-start justify-between",
        density === "compact" ? "gap-2 px-3 py-2" : "gap-3 px-6 pt-5 pb-4",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1
            className={cn(
              "break-words font-semibold tracking-tight text-foreground",
              density === "compact" ? "text-base" : "text-xl",
            )}
          >
            {title}
          </h1>
          <IterationResultBadge result={result} label={resultLabel} />
        </div>
        <IterationResultMetadata
          clientName={clientName}
          clientLogo={clientLogo}
          model={model}
          timestamp={timestamp}
          iterationId={iterationId}
          details={details}
          density={density}
        />
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

export function IterationResultMetadata({
  clientName,
  clientLogo,
  model,
  timestamp,
  iterationId,
  details,
  density = "page",
}: {
  clientName?: string;
  clientLogo?: string;
  model?: string;
  timestamp?: number;
  iterationId: string;
  details?: ReactNode;
  density?: "page" | "compact";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div
        className={cn(
          "text-muted-foreground",
          density === "compact" ? "text-xs" : "text-sm",
        )}
      >
        <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          {clientName ? (
            <span className="inline-flex items-center gap-1.5">
              {clientLogo ? (
                <img
                  alt=""
                  aria-hidden="true"
                  className="size-4 rounded object-contain"
                  src={clientLogo}
                />
              ) : null}
              <span>{clientName}</span>
            </span>
          ) : null}
          {model ? (
            <span className="inline-flex items-center gap-1.5">
              <span>Model</span>
              <span className="text-foreground">{model}</span>
            </span>
          ) : null}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {timestamp !== undefined ? (
          <span
            className="text-muted-foreground"
            data-testid="iteration-result-timestamp"
          >
            {formatRelativeTime(timestamp)}
          </span>
        ) : null}
        {details}
        <details className="group" data-testid="iteration-result-details">
          <summary
            aria-label="Iteration details"
            className="flex w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
          >
            <span>Details</span>
            <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-1 flex items-center gap-1.5 font-mono">
            <span>{formatRunId(iterationId)}</span>
            <CopyValueButton
              value={iterationId}
              subject="iteration ID"
              size="inline"
            />
          </div>
        </details>
      </div>
    </div>
  );
}

export function IterationResultBadge({
  result,
  label,
}: {
  result: string;
  label?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "rounded-full text-[10px] font-semibold uppercase tracking-wide",
        result === "passed"
          ? "border-success/30 bg-success/10 text-success"
          : result === "failed" || result === "timed_out"
            ? "border-destructive/30 bg-destructive/10 text-destructive"
            : result === "pending"
              ? "border-pending/30 bg-pending/10 text-pending"
              : "border-border bg-muted text-muted-foreground",
      )}
    >
      {label ?? outcomeLabel(result)}
    </Badge>
  );
}
