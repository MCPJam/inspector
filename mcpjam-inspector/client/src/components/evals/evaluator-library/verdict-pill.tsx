import {
  CircleAlert,
  CircleSlash,
  LoaderCircle,
  Minus,
  TriangleAlert,
} from "lucide-react";
import { ResultBadge } from "@mcpjam/design-system/result-badge";
import { cn } from "@/lib/utils";

/**
 * Every state an evaluator result or an iteration verdict can be in. The
 * first four mirror the runtime's ScoreStatus after a score is resolved to
 * passed or failed.
 */
export type VerdictStatus =
  | "passed"
  | "failed"
  | "error"
  | "skipped"
  | "not_applicable"
  | "running"
  | "partial";

const VERDICT = {
  error: {
    label: "Error",
    icon: CircleAlert,
    className: "border border-destructive text-destructive",
  },
  skipped: {
    label: "Skipped",
    icon: CircleSlash,
    className: "bg-muted text-muted-foreground",
  },
  not_applicable: {
    label: "Not applicable",
    icon: Minus,
    className: "border border-border text-muted-foreground",
  },
  running: {
    label: "Running",
    icon: LoaderCircle,
    className: "bg-primary/10 text-primary",
  },
  partial: {
    label: "Partial",
    icon: TriangleAlert,
    className: "bg-warning/20 text-foreground",
  },
} as const;

/**
 * One evaluator result or iteration verdict. Error is outlined and Failed is
 * a filled tint, so a crashed evaluator never reads like a bad agent. Not
 * applicable is gray and outlined because it is not a pass.
 */
export function VerdictPill({
  status,
  label,
  size = "md",
}: {
  status: VerdictStatus;
  /** Overrides the status word, e.g. "0.62" for a score. */
  label?: string;
  size?: "sm" | "md";
}) {
  if (status === "passed" || status === "failed") {
    const fallback = status === "passed" ? "Passed" : "Failed";
    return (
      <ResultBadge
        tone={status}
        data-status={status}
        accessiblePrefix={label === undefined ? undefined : `${fallback}: `}
      >
        {label ?? fallback}
      </ResultBadge>
    );
  }
  const { icon: Icon, className, label: fallback } = VERDICT[status];
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-sm font-semibold",
        size === "sm" ? "h-5 px-1.5 text-[11px]" : "h-6 px-2 text-xs",
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          size === "sm" ? "size-3" : "size-3.5",
          status === "running" && "animate-spin",
        )}
      />
      {label === undefined ? (
        fallback
      ) : (
        <>
          <span className="sr-only">{fallback}: </span>
          {label}
        </>
      )}
    </span>
  );
}
