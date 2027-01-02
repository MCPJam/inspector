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
        <p className="font-medium text-foreground">
          Part of this swarm run is not shown here
        </p>
        <p className="text-foreground/80">
          Findings and Run read the project&apos;s most recent goal runs, and
          some of this swarm run&apos;s are older. Sessions and Insights cover
          all of it.
        </p>
      </PreflightNotice>
    </div>
  );
}
