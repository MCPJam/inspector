import type { EvalTraceSpan } from "@/shared/eval-trace";
import { rebaseTraceSpans } from "@/shared/live-chat-trace";

/**
 * Puts the engine's spans on the run's clock. The engine times them from its
 * own turn start, reported as `startedAt`; the driver's spans and the eval
 * timeline count from the run start, so on any prompt after the first the
 * engine's spans would otherwise sit too early.
 */
export function engineSpansOnRunClock(
  trace: { startedAt?: number; spans?: EvalTraceSpan[] } | undefined,
  runStartedAt: number,
): EvalTraceSpan[] {
  const spans = trace?.spans ?? [];
  const startedAt = trace?.startedAt;
  return typeof startedAt === "number" && Number.isFinite(startedAt)
    ? rebaseTraceSpans(spans, startedAt - runStartedAt)
    : spans;
}

/**
 * Joins a hosted eval turn's two span lists so each tool call is recorded once.
 *
 * The driver's wrapper (`tool-<id>`) runs inside the engine's
 * (`backend-tool-<id>`), so a call the engine recorded would otherwise appear
 * twice. The engine's span stays: it carries the `traceparent` the server
 * received. The driver's tool and error spans for that call are dropped, and
 * any span under one of them moves under the engine span that replaces it. A
 * driver span the engine did not record, such as on a turn that returned no
 * trace, is kept.
 */
export function mergeHostedEvalSpans(
  driverSpans: readonly EvalTraceSpan[],
  engineSpans: readonly EvalTraceSpan[],
): EvalTraceSpan[] {
  const engineIds = new Set(engineSpans.map((span) => span.id));
  const engineCalls = new Set(
    engineSpans
      .filter(
        (span) =>
          span.category === "tool" &&
          span.toolCallId !== undefined &&
          span.id === `backend-tool-${span.toolCallId}`,
      )
      .map((span) => span.toolCallId),
  );

  // Each driver span to drop, mapped to the engine span that replaces it.
  const replacedBy = new Map<string, string>();
  for (const span of driverSpans) {
    const id = span.toolCallId;
    if (id === undefined || !engineCalls.has(id)) continue;
    if (span.id === `tool-${id}`) {
      replacedBy.set(span.id, `backend-tool-${id}`);
    } else if (span.id === `tool-err-${id}`) {
      const engineError = `backend-tool-err-${id}`;
      replacedBy.set(
        span.id,
        engineIds.has(engineError) ? engineError : `backend-tool-${id}`,
      );
    }
  }

  const kept: EvalTraceSpan[] = [];
  for (const span of driverSpans) {
    if (replacedBy.has(span.id)) continue;
    const parentId =
      span.parentId === undefined ? undefined : replacedBy.get(span.parentId);
    kept.push(parentId ? { ...span, parentId } : span);
  }
  return [...kept, ...engineSpans];
}
