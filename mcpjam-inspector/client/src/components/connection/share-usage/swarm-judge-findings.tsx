import { makeFunctionReference } from "convex/server";
import { useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import {
  classifyCheckRun,
  type SessionCheckRun,
  type SwarmPartialFinding,
} from "./session-check-runs";

const getCheckRuns = makeFunctionReference<
  "query",
  { chatSessionId: string },
  SessionCheckRun[]
>("chatSessionChecks:getCheckRunsForSession");

export function useSwarmJudgeFindings(
  chatSessionId: string,
  generationId: string | undefined,
) {
  const rows = useQuery(getCheckRuns, generationId ? { chatSessionId } : "skip");
  // Match the active goal score's generation to its stored check. A retry
  // can leave older partial findings behind even if the new check saved none.
  const checkRunId = `swarm_judge:${chatSessionId}:${generationId}`;
  const partial = rows?.find(
    (row) =>
      row.checkRunId === checkRunId &&
      row.status === "failed" &&
      classifyCheckRun(row) === "judge",
  )?.swarmPartialFindings;
  return partial?.outcome === "partial" ? partial : undefined;
}

export function SwarmJudgeFindings({
  findings,
}: {
  findings: SwarmPartialFinding[];
}) {
  return (
    <details className="group">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm py-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 group-open:rotate-90" aria-hidden />
        Criteria with cited evidence ({findings.length})
      </summary>
      <ul className="max-h-48 space-y-2 overflow-y-auto border-t border-border/50 py-2">
        {findings.map(({ criterion, citations }, index) => (
          <li key={index} className="space-y-0.5 break-words text-xs">
            <p>{criterion || `Finding ${index + 1}`}</p>
            <p className="font-mono text-muted-foreground">
              {citations.map(({ section, index }) => `${section}[${index}]`).join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function isSwarmJudgeRetryable(
  reasonCodes: string[] = [],
  error?: string,
) {
  return (
    !reasonCodes.includes("too_many_criteria") &&
    !error?.includes("(too_many_criteria)")
  );
}

export function swarmJudgeFailureMessage(
  reasonCodes: string[] = [],
  error?: string,
) {
  if (!isSwarmJudgeRetryable(reasonCodes, error))
    return "This goal has too many parts to grade. Shorten or split it into separate goals.";
  if (reasonCodes.includes("unmatched_criterion"))
    return "The judge couldn’t match this attempt’s answer to the saved goal. Run the judge again.";
  if (reasonCodes.includes("unresolved_relationship"))
    return "The judge couldn’t verify that the required App follow-up led to the receiving call. Run the judge again.";
  if (reasonCodes.includes("unresolved_receiver"))
    return "The judge couldn’t verify which tool call received the handoff. Run the judge again.";
  return "The judge couldn’t produce a grade. Run the judge again.";
}
