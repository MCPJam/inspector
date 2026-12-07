import type { EvalTraceSpan } from "@/shared/eval-trace";

/**
 * Joins a hosted eval turn's two span lists so each tool call is recorded once.
 *
 * The driver's wrapper (`tool-<id>`) runs inside the engine's
 * (`backend-tool-<id>`), so a call the engine recorded would otherwise appear
 * twice. The engine's span stays: it carries the `traceparent` the server
 * received. The driver's tool and error spans for that call are dropped, and
 * its question and mock-answer spans move under the engine's span. A driver
 * span the engine did not record, such as on a turn that returned no trace,
 * is kept.
 */
export function mergeHostedEvalSpans(
  driverSpans: readonly EvalTraceSpan[],
  engineSpans: readonly EvalTraceSpan[],
): EvalTraceSpan[] {
  const engineIds = new Set(engineSpans.map((span) => span.id));
  const recordedByEngine = (toolCallId: string | undefined) =>
    toolCallId !== undefined && engineIds.has(`backend-tool-${toolCallId}`);

  const kept: EvalTraceSpan[] = [];
  for (const span of driverSpans) {
    const id = span.toolCallId;
    if (
      recordedByEngine(id) &&
      (span.id === `tool-${id}` || span.id === `tool-err-${id}`)
    ) {
      continue;
    }
    const parentCallId = span.parentId?.startsWith("tool-")
      ? span.parentId.slice("tool-".length)
      : undefined;
    kept.push(
      recordedByEngine(parentCallId)
        ? { ...span, parentId: `backend-tool-${parentCallId}` }
        : span,
    );
  }
  return [...kept, ...engineSpans];
}
