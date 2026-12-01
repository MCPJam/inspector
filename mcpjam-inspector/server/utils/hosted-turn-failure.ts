import type { PersistedTurnTrace } from "./chat-ingestion.js";
import { describeTurnResult, type TurnResult } from "./turn-result.js";
import { isWebClientRuntimeId } from "../../shared/web-clients.js";

/** Shared by evals and synthetic sessions. A trace alone does not prove success. */
export function requiresNativeHarnessTurnResult(
  harness: string | undefined,
): boolean {
  return harness !== undefined && !isWebClientRuntimeId(harness);
}

export function getHostedTurnFailure(args: {
  turnTrace: Pick<PersistedTurnTrace, "spans"> | undefined;
  newMessageCount: number;
  turnResult?: TurnResult;
  requireTurnResult: boolean;
}): string | null {
  const explicitPauseFailure =
    args.turnResult?.state === "awaiting" ||
    args.turnResult?.state === "cancelled"
      ? describeTurnResult(args.turnResult)
      : undefined;
  if (explicitPauseFailure) return explicitPauseFailure;

  const failedStep = args.turnTrace?.spans.find(
    (span) =>
      span.status === "error" && span.category !== "tool" && !span.toolCallId,
  );
  if (args.turnResult?.state === "failed" && failedStep) {
    return `Backend step failed mid-turn: ${failedStep.name}`;
  }

  const turnStateFailure = args.turnResult
    ? args.turnResult.state !== "finished"
      ? describeTurnResult(args.turnResult)
      : undefined
    : args.requireTurnResult
      ? "turn result is missing"
      : undefined;
  if (!args.turnTrace) {
    if (turnStateFailure) return turnStateFailure;
    if (args.turnResult?.state === "finished" && args.newMessageCount > 0) {
      return null;
    }
    return "Backend stream failed during iteration (engine caught an error mid-turn)";
  }
  if (args.newMessageCount === 0) {
    return (
      turnStateFailure ??
      "Backend step returned no content (stream error or empty response)"
    );
  }
  // Tool failures belong to the caller's tool-error policy. Child error spans
  // carrying a toolCallId are tool evidence too, even with another category.
  return failedStep
    ? `Backend step failed mid-turn: ${failedStep.name}`
    : turnStateFailure ?? null;
}
