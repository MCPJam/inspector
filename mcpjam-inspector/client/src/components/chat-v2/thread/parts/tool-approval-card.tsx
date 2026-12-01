import { useState } from "react";
import { Check, ChevronDown, ShieldCheck, ShieldX, Terminal } from "lucide-react";
import { JsonEditor } from "@/components/ui/json-editor";
import { cn } from "@/lib/chat-utils";

export type ApprovalVisualState = "pending" | "approved" | "denied";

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
  return (
    <div className="text-xs">
      <div className="flex flex-col gap-2 w-full">
        <div
          className={cn(
            "flex w-full items-center gap-3 pl-3.5 pr-1.5 py-1.5 rounded-full border",
            visualState === "approved"
              ? "border-success/40 bg-success/10"
              : visualState === "denied"
              ? "border-destructive/40 bg-destructive/10"
              : "border-border/60 bg-muted/30",
          )}
        >
          <span className="inline-flex items-center gap-1.5 text-muted-foreground text-[12px] shrink-0">
            <Terminal className="h-3 w-3" />
            <span>Run</span>
          </span>
          <span className="font-mono text-[13px] text-foreground truncate min-w-0 shrink-0 max-w-[40%]">
            {displayLabel}
          </span>
          {harnessTarget && (
            <span
              data-testid="tool-approval-target"
              className="min-w-0 truncate font-mono text-[12px] text-muted-foreground"
              title={harnessTarget}
            >
              {harnessTarget}
            </span>
          )}
          {appToolAttribution && (
            <span className="inline-flex items-center rounded-full bg-foreground/5 px-1.5 py-0.5 text-[10.5px] text-muted-foreground shrink-0">
              from {appToolAttribution.appName}
            </span>
          )}
          {pageToolAttribution?.origin && (
            <span className="inline-flex items-center rounded-full bg-foreground/5 px-1.5 py-0.5 text-[10.5px] text-muted-foreground shrink-0">
              from {pageToolAttribution.origin.replace(/^https?:\/\//, "")}
            </span>
          )}

          {visualState === "pending" && (
            <>
              {paramCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setParamsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground transition-colors cursor-pointer shrink-0"
                  aria-expanded={paramsExpanded}
                >
                  {paramCount} parameter{paramCount === 1 ? "" : "s"}
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 transition-transform",
                      paramsExpanded && "rotate-180",
                    )}
                  />
                </button>
              ) : (
                <span className="px-2 text-[12px] text-muted-foreground/60 shrink-0">
                  no parameters
                </span>
              )}
              <span className="ml-auto h-4 w-px bg-border/60 shrink-0" />
              <button
                type="button"
                onClick={() => onDecision(true)}
                className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground hover:brightness-110 transition cursor-pointer"
              >
                <Check className="h-3 w-3" />
                Approve
              </button>
              <button
                type="button"
                onClick={() => onDecision(false)}
                className="inline-flex items-center rounded-full px-3 py-1 text-[12px] font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition cursor-pointer"
              >
                Deny
              </button>
            </>
          )}

          {visualState === "approved" && (
            <span className="inline-flex items-center gap-1 px-2 text-[12px] font-medium text-success">
              <ShieldCheck className="h-3 w-3" />
              Approved
            </span>
          )}
          {visualState === "denied" && (
            <span className="inline-flex items-center gap-1 px-2 text-[12px] font-medium text-destructive">
              <ShieldX className="h-3 w-3" />
              Denied
            </span>
          )}
        </div>

        {paramsExpanded && hasInput && visualState === "pending" && (
          <div className="w-full rounded-lg border border-border/40 bg-muted/20 max-h-[300px] overflow-auto">
            <JsonEditor
              height="100%"
              viewOnly
              value={inputData}
              className="p-2 text-[11px]"
              collapsible
              defaultExpandDepth={2}
            />
          </div>
        )}
      </div>
    </div>
  );
}
