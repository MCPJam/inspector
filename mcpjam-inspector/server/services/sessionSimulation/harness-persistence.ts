import type { PersistChatOutcome } from "../../utils/chat-ingestion.js";
import type { PersistedTurnTraceReceipt } from "../../utils/turn-trace-receipt.js";
import {
  releaseUncommittedHarnessLane,
  type HarnessSessionCommitPayload,
} from "../../utils/harness/harness-session-state.js";
import { logger } from "../../utils/logger.js";

export function hasConfirmedTraceReceipt(
  outcome: PersistChatOutcome,
): outcome is PersistChatOutcome & {
  turnTraceReceipt: PersistedTurnTraceReceipt;
} {
  return (
    (outcome.outcome === "saved" || outcome.outcome === "duplicate") &&
    Boolean(outcome.turnTraceReceipt)
  );
}

/** A thrown request has an ambiguous commit state, so a harness turn must stop without releasing its lane. */
export function failedHarnessPersist(
  commit: HarnessSessionCommitPayload | undefined,
): (error: unknown) => PersistChatOutcome {
  return (error) => {
    if (!commit) throw error;
    logger.error("[sessionSimulation] harness turn persist threw", error, {
      chatSessionId: commit.chatSessionId,
    });
    return { outcome: "failed", failureKind: "exception" };
  };
}

/** A rejected transcript cannot safely advance or resume the harness lane. */
export async function requirePersistedHarnessTurn(args: {
  outcome: PersistChatOutcome;
  commit: HarnessSessionCommitPayload | undefined;
  projectId: string;
  journeyRunId?: string;
  hostId?: string;
  bearer: string;
  turnError?: unknown;
}): Promise<void> {
  const { commit, outcome } = args;
  if (!commit || hasConfirmedTraceReceipt(outcome)) {
    return;
  }
  const definitelyUncommitted =
    (outcome.outcome === "failed" &&
      outcome.commitDisposition === "not-committed") ||
    outcome.outcome === "skipped" ||
    outcome.outcome === "conflict" ||
    outcome.outcome === "not-attempted" ||
    (outcome.outcome === "failed" &&
      outcome.commitDisposition === undefined &&
      outcome.status !== undefined &&
      outcome.status >= 400 &&
      outcome.status < 500 &&
      ![408, 409, 425, 429].includes(outcome.status));
  if (definitelyUncommitted) {
    await releaseUncommittedHarnessLane({
      commit,
      projectId: args.projectId,
      bearer: args.bearer,
      ...(args.journeyRunId ? { journeyRunId: args.journeyRunId } : {}),
      ...(args.hostId ? { hostId: args.hostId } : {}),
    });
  }
  if (args.turnError) throw args.turnError;
  throw Object.assign(
    new Error(
      "The conversation could not be saved. Start a new run to try again.",
    ),
    { details: { reason: "harness_persistence_failed" } },
  );
}
