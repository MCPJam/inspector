import type { PersistedTurnTrace } from "./chat-ingestion.js";
import { describeTurnResult, type TurnResult } from "./turn-result.js";

/** Shared by evals and synthetic sessions. A trace alone does not prove success. */
export function getHostedTurnFailure(args: {
  turnTrace: Pick<PersistedTurnTrace, "spans"> | undefined;
  newMessageCount: number;
  turnResult?: TurnResult;
}): string | null {
  const turnStateFailure = args.turnResult?.state === "finished"
    ? undefined
    : describeTurnResult(args.turnResult);
  const hasExplicitDisposition =
    args.turnResult?.state === "awaiting" ||
    args.turnResult?.state === "cancelled";
  if (!args.turnTrace) {
    return hasExplicitDisposition
      ? (turnStateFailure ?? null)
      : "Backend stream failed during iteration (engine caught an error mid-turn)";
  }
  if (args.newMessageCount === 0) {
    return hasExplicitDisposition
      ? (turnStateFailure ?? null)
      : "Backend step returned no content (stream error or empty response)";
  }
  // Tool failures belong to the caller's tool-error policy. Child error spans
  // carrying a toolCallId are tool evidence too, even with another category.
  const failedStep = args.turnTrace.spans.find(
    (span) =>
      span.status === "error" && span.category !== "tool" && !span.toolCallId,
  );
  return failedStep
    ? `Backend step failed mid-turn: ${failedStep.name}`
    : turnStateFailure ?? null;
}
