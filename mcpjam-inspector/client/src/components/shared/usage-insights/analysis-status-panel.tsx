import {
  AlertTriangle,
  Ban,
  CircleSlash,
  Clock,
  LogIn,
  RefreshCw,
  Target,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { cn } from "@/lib/utils";
import type {
  AnalysisStatus,
  AnalysisStatusKind,
} from "@/components/shared/usage-insights/analysis-status";

const ICONS: Record<AnalysisStatusKind, LucideIcon> = {
  empty: Target,
  notRun: Ban,
  noTranscripts: CircleSlash,
  guest: LogIn,
  deferred: Clock,
  analyzing: RefreshCw,
  waiting: Clock,
  failed: AlertTriangle,
  provisional: Clock,
  grouping: RefreshCw,
};

/**
 * One empty insights view, saying why it is empty (see `analysisStatus`).
 *
 * The Analyze now button renders only when the status offers it, the caller
 * can act on it (a swarm passes no handler), and the reader is a member: the
 * mutation refuses a guest outright, so a guest gets the sentence alone.
 */
export function AnalysisStatusPanel({
  status,
  onAnalyzeNow,
  busy = false,
  variant = "panel",
  className,
  testId = "analysis-status",
}: {
  status: AnalysisStatus;
  onAnalyzeNow?: () => void;
  busy?: boolean;
  variant?: "panel" | "banner";
  className?: string;
  testId?: string;
}) {
  const Icon = ICONS[status.kind];
  const spinning = status.kind === "analyzing" || status.kind === "grouping";
  if (variant === "banner") {
    return (
      <div
        role="status"
        data-testid={testId}
        data-status={status.kind}
        className={cn(
          "flex shrink-0 items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground",
          className,
        )}
      >
        <Icon
          aria-hidden
          className={cn(
            "mt-0.5 h-3.5 w-3.5 shrink-0",
            spinning && "animate-spin",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="font-medium text-foreground">{status.title}</span>{" "}
          {status.body}
        </span>
        {status.action === "analyze_now" && onAnalyzeNow ? (
          <AnalyzeNowForMembers onAnalyzeNow={onAnalyzeNow} busy={busy} />
        ) : null}
      </div>
    );
  }
  return (
    <div
      role="status"
      data-testid={testId}
      data-status={status.kind}
      className={cn("flex flex-col items-center gap-2 text-center", className)}
    >
      <Icon
        aria-hidden
        className={cn(
          "h-6 w-6 text-muted-foreground/60",
          spinning && "animate-spin",
        )}
      />
      <p className="text-sm font-medium">{status.title}</p>
      <p className="max-w-md text-xs text-muted-foreground">{status.body}</p>
      {status.action === "analyze_now" && onAnalyzeNow ? (
        <AnalyzeNowForMembers onAnalyzeNow={onAnalyzeNow} busy={busy} />
      ) : null}
    </div>
  );
}

/**
 * Analyze now, for members only. Mount it only where the button would show,
 * so the member check (a Convex query) runs only where it can change what
 * renders.
 */
export function AnalyzeNowForMembers({
  onAnalyzeNow,
  busy,
}: {
  onAnalyzeNow: () => void;
  busy: boolean;
}) {
  if (useIsMemberActor() !== true) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 rounded-md px-2.5 text-[11px]"
      disabled={busy}
      // Never wired straight to onClick: React would hand the handler a
      // synthetic event, and the rebuild path serializes its argument.
      onClick={() => onAnalyzeNow()}
    >
      <RefreshCw
        aria-hidden
        className={cn("mr-1.5 h-3 w-3", busy && "animate-spin")}
      />
      {busy ? "Starting…" : "Analyze now"}
    </Button>
  );
}
