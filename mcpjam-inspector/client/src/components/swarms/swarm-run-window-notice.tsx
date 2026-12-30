/**
 * The swarm run page's notice for a swarm run the overview does not fully
 * hold. Findings and Run read the overview's rows, which cover only the
 * project's most recent goal runs; Sessions and Insights read the swarm run's
 * own run ids, so they cover all of it.
 */
import { cn } from "@mcpjam/design-system/cn";
import { PreflightNotice } from "@/components/evaluate/preflight-notice";

export function SwarmRunWindowNotice({ className }: { className?: string }) {
  return (
    <div
      role="status"
      data-testid="swarm-run-window-notice"
      className={cn("min-w-0", className)}
    >
      <PreflightNotice className="text-sm">
        <p className="text-foreground/90">
          Some older sessions from this run aren&apos;t shown here. See Sessions
          or Insights for the full run.
        </p>
      </PreflightNotice>
    </div>
  );
}
