import { CaseAccounts } from "../run-account-facts";
import type {
  EvalRunDecisionChain,
  EvalRunDecisionDiagnostic,
} from "@mcpjam/sdk/contract";
import type { ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import type { IterationTab } from "@/lib/eval-route-types";
import { IterationResultHeader } from "@/components/evals/iteration-result-header";
import { runClientLogo } from "../../evals/helpers";
import type { EvalIteration } from "../../evals/types";
import type { TrialChainDisplay } from "../case-scorecard/trial-chain-state";
import { IterationReport } from "./iteration-report";
import { iterationOutcome, outcomeLabel } from "./outcome";
import type { MatrixTarget } from "./result-page-links";

export function IterationResultsPage({
  iteration,
  iterationNumber,
  sourceProjectId,
  target,
  diagnostic,
  chain,
  chainDisplay,
  onRetryChain,
  onEditCase,
  onEditScripts,
  onEditJudge,
  pager,
  share,
  tab,
  onTabChange,
}: {
  iteration: EvalIteration;
  iterationNumber: number;
  sourceProjectId?: string | null;
  target: MatrixTarget;
  diagnostic?: EvalRunDecisionDiagnostic;
  chain?: EvalRunDecisionChain;
  chainDisplay?: TrialChainDisplay;
  onRetryChain?: () => void;
  onEditCase?: () => void;
  onEditScripts?: () => void;
  onEditJudge?: () => void;
  pager?: ReactNode;
  share?: ReactNode;
  tab?: IterationTab;
  onTabChange?: (tab: IterationTab) => void;
}) {
  return (
    // A fixed-height flex column: the Trace tab collapses in a scrolling page.
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-testid="iteration-results-page"
    >
      <IterationResultHeader
        title={`Iteration #${iterationNumber}`}
        result={iterationOutcome(iteration)}
        resultLabel={outcomeLabel(iterationOutcome(iteration))}
        clientName={target.client}
        clientLogo={runClientLogo(target.run)}
        model={target.model}
        timestamp={
          iteration.createdAt ?? iteration.startedAt ?? iteration.updatedAt
        }
        iterationId={iteration._id}
        details={<CaseAccounts run={target.run} testCaseId={iteration.testCaseId} />}
        actions={
          <>
            {pager}
            {share}
            {onEditCase ? (
              <Button onClick={onEditCase}>Edit test case</Button>
            ) : null}
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col px-6 pb-4">
        <IterationReport
          fullIterationPage
          iteration={iteration}
          sourceProjectId={sourceProjectId}
          target={target}
          diagnostic={diagnostic}
          chain={chain}
          chainDisplay={chainDisplay}
          onRetryChain={onRetryChain}
          onEditScripts={onEditScripts}
          onEditJudge={onEditJudge}
          traceDetailPlacement="auto"
          tab={tab}
          onTabChange={onTabChange}
        />
      </div>
    </div>
  );
}
