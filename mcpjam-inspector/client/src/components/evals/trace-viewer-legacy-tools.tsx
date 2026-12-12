import { Code2, Columns2, Loader2 } from "lucide-react";
import type { ComponentProps } from "react";
import { JsonEditor } from "@/components/ui/json-editor";
import { cn } from "@/lib/utils";
import { ToolCallsDiffView } from "./tool-calls-diff-view";
import { RefusedToolCalls } from "./refused-tool-calls";

type ToolCall = ComponentProps<typeof ToolCallsDiffView>["expected"][number];
type RefusedCalls = NonNullable<
  ComponentProps<typeof ToolCallsDiffView>["refused"]
>;

export function TraceViewerLegacyTools({
  expected,
  actual,
  rawActual,
  refused,
  isLoading,
  layout,
  onLayoutChange,
}: {
  expected: ToolCall[];
  actual: ToolCall[];
  rawActual: ToolCall[];
  refused: RefusedCalls;
  isLoading: boolean;
  layout: "diff" | "json";
  onLayoutChange: (layout: "diff" | "json") => void;
}) {
  const layoutToggle = (
    <div className="flex items-center gap-1 rounded-md border border-border/40 bg-background p-0.5">
      <button
        type="button"
        onClick={() => onLayoutChange("diff")}
        className={cn(
          "inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors",
          layout === "diff"
            ? "bg-primary/10 font-medium text-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
        title="Structured diff view"
        data-testid="trace-viewer-tools-layout-diff"
      >
        <Columns2 className="size-3" aria-hidden />
        Diff
      </button>
      <button
        type="button"
        onClick={() => onLayoutChange("json")}
        className={cn(
          "inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors",
          layout === "json"
            ? "bg-primary/10 font-medium text-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
        title="Raw JSON view"
        data-testid="trace-viewer-tools-layout-json"
      >
        <Code2 className="size-3" aria-hidden />
        JSON
      </button>
    </div>
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-testid="trace-viewer-tools-compare"
    >
      {layout === "diff" ? (
        <ToolCallsDiffView
          expected={expected}
          actual={actual}
          isLoading={isLoading}
          headerTrailing={layoutToggle}
          refused={refused}
        />
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-end">{layoutToggle}</div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:flex-row">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-md border border-border/40 bg-muted/10 p-3">
              <div className="shrink-0 text-xs font-medium uppercase text-muted-foreground">
                Expected
              </div>
              {expected.length === 0 ? (
                <div className="text-xs italic text-muted-foreground">
                  No expected tool calls
                </div>
              ) : (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-border/30 bg-background/50">
                  <JsonEditor
                    value={expected}
                    viewOnly
                    collapsible
                    defaultExpandDepth={2}
                    collapseStringsAfterLength={160}
                    height="100%"
                    className="min-h-0"
                  />
                </div>
              )}
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-md border border-border/40 bg-muted/10 p-3">
              <div className="flex shrink-0 items-center gap-1.5 text-xs font-medium uppercase text-muted-foreground">
                Actual
                {isLoading ? (
                  <Loader2
                    className="h-3 w-3 shrink-0 animate-spin"
                    aria-hidden
                    data-testid="trace-viewer-actual-loading"
                  />
                ) : null}
              </div>
              {rawActual.length === 0 ? (
                <div className="text-xs italic text-muted-foreground">
                  No tool calls made
                </div>
              ) : (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-border/30 bg-background/50">
                  <JsonEditor
                    value={rawActual.map(({ toolName, arguments: args }) => ({
                      toolName,
                      arguments: args,
                    }))}
                    viewOnly
                    collapsible
                    defaultExpandDepth={2}
                    collapseStringsAfterLength={160}
                    height="100%"
                    className="min-h-0"
                  />
                </div>
              )}
            </div>
          </div>
          <RefusedToolCalls
            calls={refused}
            className="max-h-[40%] shrink-0 overflow-auto"
          />
        </>
      )}
    </div>
  );
}
