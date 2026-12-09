import type { EvalTraceSpan } from "@/shared/eval-trace";
import { caseApprovalBlockedResult, personaDeniedCallResult, refusedCallResult, type ClientDenial } from "@/shared/tool-approval";

type RefusalFields = Pick<EvalTraceSpan, "clientDenial" | "clientRefused">;

const approvalDecisions = new WeakMap<object, RefusalFields>();

export function emulatedPersonaApprovalResult(deniedByPersona: boolean) {
  const result = deniedByPersona ? personaDeniedCallResult() : refusedCallResult();
  approvalDecisions.set(result, deniedByPersona
    ? { clientRefused: true }
    : { clientDenial: "refused" });
  return result;
}

export function emulatedCaseApprovalResult(answer: ClientDenial) {
  const result = caseApprovalBlockedResult(answer);
  if (answer === "refused") approvalDecisions.set(result, { clientDenial: "refused" });
  return result;
}

export function emulatedApprovalTraceFields(result: unknown): RefusalFields {
  return (result && typeof result === "object"
    ? approvalDecisions.get(result)
    : undefined) ?? {};
}

export function emulatedAutoDeniedToolSpan({
  parentId,
  promptIndex,
  stepIndex,
  toolCallId,
  toolName,
  offsetMs,
}: {
  parentId: string;
  promptIndex: number;
  stepIndex: number;
  toolCallId: string;
  toolName: string;
  offsetMs: number;
}): EvalTraceSpan {
  return {
    id: `backend-tool-${toolCallId}`,
    parentId,
    category: "tool",
    name: toolName,
    promptIndex,
    stepIndex,
    toolCallId,
    toolName,
    startMs: offsetMs,
    endMs: offsetMs,
    status: "error",
    clientRefused: true,
  };
}
