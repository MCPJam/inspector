/**
 * A web client turn's receipts: the ledger rows grading reads, by one path
 * whichever ledger keeps them. A hosted turn reads its lease's own rows
 * through the front desk, with the arguments parsed from the JSON text the
 * ledger kept, so a call that landed on another replica is graded on what
 * the server got. A local turn reads this process's ledger, which its calls
 * never leave. A refused row keeps its reason, and a policy denial its own.
 */
import { logger } from "../../utils/logger.js";
import type { HeldRow } from "./hold-gate.js";
import type { ToolCallLedger } from "./tool-call-ledger.js";
import type { TurnReceipt, TurnReceiptReader } from "./turn-calls.js";

/** A ledger row as a receipt. */
export function receiptOf(row: HeldRow): TurnReceipt {
  const { id, connectorId, toolName, toolUseId, forwardedAt } = row;
  const common = {
    id,
    connectorId,
    toolName,
    ...(toolUseId ? { toolUseId } : {}),
    forwardedAt,
  };
  if (row.state === "refused")
    return {
      ...common,
      state: "refused",
      reason: row.denial?.reason ?? row.refusal,
      ...(row.denial ? { denial: row.denial } : {}),
    };
  return {
    ...common,
    state: row.state,
    ...(row.settledAt ? { settledAt: row.settledAt } : {}),
    ...(row.arguments ? { arguments: row.arguments } : {}),
    ...(row.argsInBlob ? { argsInBlob: true } : {}),
  };
}

/** The lease's own rows, read through the front desk during the turn or after it. */
export function leaseReceipts(lease: {
  calls(): Promise<HeldRow[]>;
}): TurnReceiptReader {
  return {
    async forTurn() {
      try {
        return (await lease.calls()).map(receiptOf);
      } catch (error) {
        logger.warn(
          "[web-clients] the turn's ledger could not be read, so its tool calls are unknown",
          { message: error instanceof Error ? error.message : String(error) },
        );
        return null;
      }
    },
  };
}

/** This process's ledger, for a turn whose calls only this process forwards. */
export function ledgerReceipts(ledger: ToolCallLedger): TurnReceiptReader {
  return {
    forTurn: async (turnId) => ledger.forTurn(turnId).map(receiptOf),
  };
}

/** A turn the front desk gave no lease forwarded nothing to record. */
export const NO_RECEIPTS: TurnReceiptReader = { forTurn: async () => [] };
