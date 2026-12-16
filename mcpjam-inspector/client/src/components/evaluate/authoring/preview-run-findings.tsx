import { ChevronDown } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { ActionableFindingsPanel } from "@/components/shared/actionable-insights/actionable-findings-panel";
import { useInsightsEnvelope } from "@/components/shared/actionable-insights/use-insights-envelope";
import { ErrorBoundary } from "@/components/ui/error-boundary";

function SavedFindings({ runId }: { runId: string }) {
  const envelope = useInsightsEnvelope({ kind: "eval_run", suiteRunId: runId });
  if (envelope?.status !== "completed") return null;

  return (
    <Collapsible className="shrink-0 border-b px-5 py-1">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group -ml-2">
          Findings ({envelope.findings.length})
          <ChevronDown className="group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="max-h-[40vh] overflow-y-auto">
        <ActionableFindingsPanel
          envelope={envelope}
          context={{ rerunLabel: "this Benchmark" }}
        />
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
