import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { PersonaClientDriver } from "./persona-client-driver.js";

/** Rebuild from host decisions, never the tool output or a claimed span field.
 * App calls have no model call id. Keep their own identity beside the turn's
 * last tool instead of inventing a model execution that scoring could count. */
export function preferenceSpans(
  spans: EvalTraceSpan[],
  evidence: PersonaClientDriver["preferenceEvidence"],
): EvalTraceSpan[] {
  let anchor = spans.at(-1);
  for (const span of spans) {
    if (span.category === "tool" && span.toolCallId) anchor = span;
  }
  return spans.map(({ reusedApproval, appApprovalReuses, appApprovalReusesOmitted, ...span }, index) => ({
    ...span,
    ...(span.category === "tool" &&
    span.toolCallId &&
    evidence.calls.has(span.toolCallId)
      ? { reusedApproval: true as const }
      : {}),
    ...(spans[index] === anchor && evidence.apps.length
      ? { appApprovalReuses: [...evidence.apps] }
      : {}),
    ...(spans[index] === anchor && evidence.appsOmitted
      ? { appApprovalReusesOmitted: evidence.appsOmitted }
      : {}),
  }));
}
