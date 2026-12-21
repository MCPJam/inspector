/**
 * The client page a swarm goal run used (HARN-266, acceptance criterion 7),
 * beside the session the Run tab shows. It reads the goal run that tab
 * already subscribes to, so it adds no read. A run with no record used the
 * original page and shows nothing.
 */
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  CLIENT_PAGE_HINT,
  clientPageLabel,
  type RunClientPage,
} from "@/lib/client-page-labels";

export function GoalRunClientPage({
  page,
}: {
  /** Undefined until the goal run has answered. */
  page: RunClientPage | undefined;
}) {
  if (!page) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="shrink-0 rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
          data-testid="swarm-run-client-page"
        >
          {clientPageLabel(page)}
        </span>
      </TooltipTrigger>
      <TooltipContent>{CLIENT_PAGE_HINT}</TooltipContent>
    </Tooltip>
  );
}
