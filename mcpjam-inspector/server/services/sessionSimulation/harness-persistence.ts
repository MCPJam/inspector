import type { PersistChatOutcome } from "../../utils/chat-ingestion.js";
import type { PersistedTurnTraceReceipt } from "../../utils/turn-trace-receipt.js";
import {
  markUncommittedHarnessLaneUnknown,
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

/**
 * A turn persist that threw instead of returning an outcome.
 *
 * For a harness turn it becomes a failed outcome so its lease is marked
 * unknown. Any other turn keeps the throw it had.
 */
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

/** A rejected transcript or unconfirmed required trace cannot advance the run. */
export async function requirePersistedHarnessTurn(args: {
  outcome: PersistChatOutcome;
  commit: HarnessSessionCommitPayload | undefined;
  requireTraceReceipt?: boolean;
  requestId?: string;
  projectId: string;
  journeyRunId?: string;
  hostId?: string;
  bearer: string;
  turnError?: unknown;
}): Promise<void> {
  const { commit, outcome } = args;
  const traceConfirmed = hasConfirmedTraceReceipt(outcome);
  if (!commit) {
    if (!args.requireTraceReceipt || traceConfirmed) return;
    if (args.turnError) throw args.turnError;
    throw Object.assign(
      new Error("The turn trace could not be confirmed. Check the original run before trying again."),
      { details: { reason: "trace_receipt_unconfirmed" } },
    );
  }
  // A duplicate trace can confirm a previous write. Only a first-write
  // acknowledgement confirms that this request committed its native sidecar.
  if (outcome.outcome === "saved" && (!args.requireTraceReceipt || traceConfirmed)) return;
  if (args.requestId) {
    await markUncommittedHarnessLaneUnknown({
      commit,
      requestId: args.requestId,
      projectId: args.projectId,
      bearer: args.bearer,
      ...(args.journeyRunId ? { journeyRunId: args.journeyRunId } : {}),
      ...(args.hostId ? { hostId: args.hostId } : {}),
    });
  }
  if (args.turnError) throw args.turnError;
  if (outcome.outcome === "duplicate") {
    throw Object.assign(
      new Error(
        "Couldn't confirm this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.",
      ),
      { details: { reason: "harness_persistence_unknown" } },
    );
  }
  throw Object.assign(
    new Error(
      "Couldn't save this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.",
    ),
    { details: { reason: "harness_persistence_failed" } },
  );
}
