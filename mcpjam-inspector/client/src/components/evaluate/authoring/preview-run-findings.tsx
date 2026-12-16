import { ChevronDown } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { ActionableFindingsList } from "@/components/shared/actionable-insights/actionable-findings-panel";
import { selectCurrentFindings } from "@/lib/insights-envelope-api";
import { useInsightsEnvelope } from "@/components/shared/actionable-insights/use-insights-envelope";
import { ErrorBoundary } from "@/components/ui/error-boundary";

function SavedFindings({ runId }: { runId: string }) {
  const envelope = useInsightsEnvelope({ kind: "eval_run", suiteRunId: runId });
  if (!envelope) return null;
  if (envelope.currentFindings == null && envelope.status !== "completed")
    return null;
  const findings = selectCurrentFindings(envelope);
  const { observationState } = envelope;
  const incomplete =
    observationState === "partial" || observationState === "unavailable";

  return (
    <Collapsible className="shrink-0 border-b px-5 py-1">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group -ml-2">
          Findings ({findings.length})
          <ChevronDown className="group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="max-h-[40vh] overflow-y-auto">
        {findings.length === 0 && incomplete ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {observationState === "unavailable"
              ? "There isn’t enough recorded evidence to explain this run."
              : "No findings saved for this run. Evidence is incomplete."}
          </p>
        ) : (
          <ActionableFindingsList
            findings={findings}
            envelope={envelope}
            context={{ rerunLabel: "this Benchmark" }}
          />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function PreviewRunFindings({ runId }: { runId: string }) {
  return (
    <ErrorBoundary name="preview-run-findings" fallback={null}>
      <SavedFindings runId={runId} />
    </ErrorBoundary>
  );
}
