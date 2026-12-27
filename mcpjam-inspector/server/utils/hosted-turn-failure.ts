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
  const result = args.turnResult;
  if (result?.state === "awaiting" || result?.state === "cancelled") {
    return describeTurnResult(result);
  }

  // Tool and tool-child failures belong to the caller's tool-error policy.
  const failedStep = args.turnTrace?.spans.find(
    (span) =>
      span.status === "error" && span.category !== "tool" && !span.toolCallId,
  );
  if (failedStep && (result?.state === "failed" || args.newMessageCount !== 0)) {
    return `Backend step failed mid-turn: ${failedStep.name}`;
  }

  const turnStateFailure = (result || args.requireTurnResult) && result?.state !== "finished"
    ? describeTurnResult(result)
    : undefined;
  if (!args.turnTrace) {
    if (turnStateFailure) return turnStateFailure;
    if (result?.state === "finished" && args.newMessageCount > 0) {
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
  return turnStateFailure ?? null;
}
