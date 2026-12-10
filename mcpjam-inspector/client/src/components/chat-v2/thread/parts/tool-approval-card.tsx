import { useState } from "react";
import { Check, ChevronDown, ShieldCheck, ShieldX } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/chat-utils";
import { Payload, Reveal, ToolMark } from "./tool-call-group";
import { toolCallSummary, toolIcon } from "./live-tool-call-group";

export type ApprovalVisualState = "pending" | "approved" | "denied";

/**
 * A tool call waiting on the person: the grouped tool call's row (mark, the
 * call in plain words, its input a click away) with Approve and Deny, which
 * wrap under the call when the transcript is narrow.
 */
export function ToolApprovalCard({
  displayLabel,
  harnessTarget,
  appToolAttribution,
  pageToolAttribution,
  hasInput,
  inputData,
  visualState,
  onDecision,
}: {
  displayLabel: string;
  harnessTarget?: string | null;
  appToolAttribution?: { appName: string } | null;
  pageToolAttribution?: { origin?: string } | null;
  hasInput: boolean;
  inputData: unknown;
  visualState: ApprovalVisualState;
  onDecision: (approved: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const pending = visualState === "pending";
  // A harness command is approved as its literal line (the target), never as
  // the model's description of it.
  const summary = toolCallSummary(
    displayLabel,
    harnessTarget ? undefined : inputData,
  );
  const meta = [
    appToolAttribution?.appName && `from ${appToolAttribution.appName}`,
    pageToolAttribution?.origin &&
      `from ${pageToolAttribution.origin.replace(/^https?:\/\//, "")}`,
  ].filter((value): value is string => Boolean(value));
  return (
    <div
      data-slot="tool-approval"
      className="@container rounded-xl border border-border/60 bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 py-1.5 pl-1 pr-1.5">
        <button
          type="button"
          disabled={!hasInput}
          aria-expanded={hasInput ? open : undefined}
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-2.5 rounded-lg px-2 py-1 text-left text-sm disabled:cursor-default"
        >
          <ToolMark icon={toolIcon(displayLabel)} live={pending} />
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span
              data-ph-no-capture
              className="ph-no-capture min-w-0 truncate text-foreground/75"
              title={displayLabel}
            >
              {summary}
            </span>
            {harnessTarget && (
              <span
                data-testid="tool-approval-target"
                className="min-w-0 truncate font-mono text-[11px] text-foreground/75"
                title={harnessTarget}
              >
                {harnessTarget}
              </span>
            )}
            <span className="hidden min-w-0 shrink-[2] truncate font-mono text-[11px] text-foreground/75 @lg:inline">
              {displayLabel}
            </span>
            {meta.map((value) => (
              <span
                key={value}
                className="min-w-0 shrink-[2] truncate font-mono text-[11px] text-foreground/75"
                title={value}
              >
                {value}
              </span>
            ))}
          </span>
          {hasInput && (
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
                open && "rotate-180",
              )}
              aria-hidden
            />
          )}
        </button>

        {pending ? (
          // Wrapped under the call, the buttons start where the summary text does.
          <div className="flex shrink-0 items-center gap-1 @max-[24rem]:basis-full @max-[24rem]:pl-9.5 @min-[24rem]:ml-auto">
            <Button
              type="button"
              size="sm"
              onClick={() => onDecision(true)}
              className="h-7 rounded-lg"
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

      {hasInput && (
        <Reveal open={open}>
          <div className="border-t border-border/40 px-3 pb-3 pt-2">
            <Payload label="Input" value={inputData} />
          </div>
        </Reveal>
      )}
    </div>
  );
}
