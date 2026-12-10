import { useState } from "react";
import { Check, ChevronDown, ShieldCheck, ShieldX } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/chat-utils";
import { Payload, Reveal, ToolMark } from "./tool-call-group";
import { toolIcon } from "./live-tool-call-group";

export type ApprovalVisualState = "pending" | "approved" | "denied";

/**
 * A tool call waiting on the person, drawn like a grouped tool call: the
 * tool's mark and name, its arguments a click away, and Approve and Deny that
 * wrap under the call when the transcript is narrow.
 */
export function ToolApprovalCard({
  displayLabel,
  harnessTarget,
  appToolAttribution,
  pageToolAttribution,
  paramCount,
  hasInput,
  inputData,
  visualState,
  onDecision,
}: {
  displayLabel: string;
  harnessTarget?: string | null;
  appToolAttribution?: { appName: string } | null;
  pageToolAttribution?: { origin?: string } | null;
  paramCount: number;
  hasInput: boolean;
  inputData: unknown;
  visualState: ApprovalVisualState;
  onDecision: (approved: boolean) => void;
}) {
  const [paramsExpanded, setParamsExpanded] = useState(false);
  const pending = visualState === "pending";
  const canExpand = pending && hasInput && paramCount > 0;
  const sources = [
    appToolAttribution?.appName,
    pageToolAttribution?.origin?.replace(/^https?:\/\//, ""),
  ].filter((source): source is string => Boolean(source));
  return (
    <div
      data-slot="tool-approval"
      className={cn(
        "rounded-xl border bg-card text-card-foreground",
        pending ? "border-primary/40" : "border-border/60",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-1.5 pl-3 pr-1.5">
        <button
          type="button"
          disabled={!canExpand}
          aria-expanded={canExpand ? paramsExpanded : undefined}
          onClick={() => setParamsExpanded((value) => !value)}
          className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-2.5 rounded-lg py-0.5 text-left text-sm disabled:cursor-default"
        >
          <ToolMark icon={toolIcon(displayLabel)} />
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="shrink-0 text-foreground/75">Run</span>
            <span
              className="min-w-0 truncate font-mono text-[13px] text-foreground"
              title={displayLabel}
            >
              {displayLabel}
            </span>
            {harnessTarget && (
              <span
                data-testid="tool-approval-target"
                className="min-w-0 truncate font-mono text-xs text-foreground/75"
                title={harnessTarget}
              >
                {harnessTarget}
              </span>
            )}
            {sources.map((source) => (
              <span
                key={source}
                className="min-w-0 truncate text-xs text-foreground/75"
                title={source}
              >
                from {source}
              </span>
            ))}
          </span>
          {pending && (
            <span className="shrink-0 text-xs text-foreground/75">
              {paramCount > 0
                ? `${paramCount} parameter${paramCount === 1 ? "" : "s"}`
                : "No parameters"}
            </span>
          )}
          {canExpand && (
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
                paramsExpanded && "rotate-180",
              )}
              aria-hidden
            />
          )}
        </button>

        {pending ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              onClick={() => onDecision(true)}
              className="h-7 rounded-lg bg-primary-strong text-primary-strong-foreground hover:bg-primary-strong/90"
            >
              <Check className="size-3.5" />
              Approve
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onDecision(false)}
              className="h-7 rounded-lg text-foreground/75"
            >
              Deny
            </Button>
          </div>
        ) : (
          <span className="chat-status-pop ml-auto inline-flex shrink-0 items-center gap-1 px-2 text-xs font-medium text-foreground/75">
            {visualState === "approved" ? (
              <ShieldCheck className="size-3.5 text-success" aria-hidden />
            ) : (
              <ShieldX className="size-3.5 text-destructive" aria-hidden />
            )}
            {visualState === "approved" ? "Approved" : "Denied"}
          </span>
        )}
      </div>

      {canExpand && (
        <Reveal open={paramsExpanded}>
          <div className="border-t border-border/40 px-3 pb-3 pt-2">
            <Payload label="Input" value={inputData} />
          </div>
        </Reveal>
      )}
    </div>
  );
}
