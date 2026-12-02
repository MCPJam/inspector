import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { isConvexQueryUnavailable } from "@/lib/convex-error";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { cn } from "@/lib/utils";
import type { PendingGenerated } from "@/lib/evals/generated-recovery-api";
import {
  useGeneratedDismissal,
  usePendingGenerated,
} from "./use-generated-recovery";

type Scope = { projectId: string; suiteId: string };

/** Rollout switch for offering generated tests back on the suite page. */
export const EVAL_GENERATED_RECOVERY_FLAG = "eval-generated-tests-recovery";

function minutesAgo(timestamp: number) {
  const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** "From 2 generations, the latest 35 min ago" under the banner's count. */
export function pendingSummary(pending: PendingGenerated) {
  const latest = pending.groups[0]?.createdAt;
  if (!latest) return undefined;
  const count = pending.groups.length;
  return count === 1
    ? `Generated ${minutesAgo(latest)}`
    : `From ${count} generations, the latest ${minutesAgo(latest)}`;
}

/** Dismiss with an inline confirm. A dialog would be heavier than the act. */
export function DismissGeneratedButton({
  scope,
  count,
  label = "Dismiss",
  onDismissed,
}: {
  scope: Scope;
  count: number;
  label?: string;
  onDismissed?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const dismiss = useGeneratedDismissal(scope);
  const noun = count === 1 ? "1 generated test" : `${count} generated tests`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <p className="text-sm font-semibold">Dismiss {noun}?</p>
        <p className="text-sm text-muted-foreground">
          They are not in your suite. You can undo this for a few seconds.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Keep them
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const done = await dismiss();
              setBusy(false);
              if (!done) return;
              setOpen(false);
              onDismissed?.();
            }}
          >
            {busy ? "Dismissing…" : `Dismiss ${count === 1 ? "it" : count}`}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Banner({
  scope,
  standalone,
  onReview,
}: {
  scope: Scope;
  standalone: boolean;
  onReview: () => void;
}) {
  const pending = usePendingGenerated(scope.suiteId);
  if (!pending || (!pending.waitingCount && !pending.running)) return null;
  const count = pending.waitingCount;
  const running = pending.running;
  return (
    <div
      data-testid="pending-generated-banner"
      className={cn(
        "flex flex-wrap items-center gap-3 bg-primary/10 px-4 py-2.5",
        standalone
          ? "rounded-xl border border-primary/25"
          : "border-b border-primary/20",
      )}
    >
      {running ? (
        <Loader2
          className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          aria-hidden
        />
      ) : (
        <Sparkles className="size-4 shrink-0 text-primary" aria-hidden />
      )}
      <p className="min-w-[12rem] flex-1 text-sm">
        <span className="font-semibold">
          {running
            ? "Generating tests…"
            : count === 1
              ? "1 generated test not added yet"
              : `${count} generated tests not added yet`}
        </span>
        <span className="block text-xs text-muted-foreground">
          {running ? `${count} written so far` : pendingSummary(pending)}
        </span>
      </p>
      {!running && count > 0 && (
        <DismissGeneratedButton scope={scope} count={count} />
      )}
      <Button variant="outline" size="sm" className="h-8" onClick={onReview}>
        {running ? "View" : "Review"}
      </Button>
    </div>
  );
}

/**
 * Generated tests the suite never added, offered back on the suite page.
 * Renders nothing while loading, when none are waiting, or if the query is not
 * deployed yet: it is a convenience on top of the page, never a blocker.
 */
export function PendingGeneratedBanner({
  projectId,
  suiteId,
  standalone = false,
  onReview,
}: {
  projectId: string;
  suiteId: string;
  /** Above the empty-suite hero, rather than inside the Test Cases card. */
  standalone?: boolean;
  onReview: () => void;
}) {
  const enabled = useFeatureFlagEnabled(EVAL_GENERATED_RECOVERY_FLAG) === true;
  if (!enabled) return null;
  return (
    <ErrorBoundary
      name="pending_generated_tests"
      fallback={null}
      isExpectedError={isConvexQueryUnavailable}
    >
      <Banner
        scope={{ projectId, suiteId }}
        standalone={standalone}
        onReview={onReview}
      />
    </ErrorBoundary>
  );
}
