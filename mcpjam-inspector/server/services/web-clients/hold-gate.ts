import type { GrantHold, Refusal } from "./front-desk.js";
import type { WebConnector } from "./connectors.js";
import { paramsOf, toolUseIdOf } from "./forwarding-gate.js";
import type { RpcRequest } from "./forwarding-wire.js";
import type { DurableToolCallLedger, LedgerEntry } from "./tool-call-ledger.js";
import { webTurnApprover } from "./turn-approval.js";
import type { HarnessPolicyBlockRecord } from "../../utils/harness/harness-proxy-policy-enforcement.js";

export type ConnectorHold = GrantHold & {
  leaseId: string;
  turnId: string;
  runId: string;
  status: "active" | "held";
  openedAt?: number;
};

export type HeldCall = ReturnType<typeof heldCall>;

/** A ledger row as a turn reads it back: forwarded, settled, or refused with why. */
export type HeldRow = (
  | LedgerEntry
  | (Omit<LedgerEntry, "state"> & {
      state: "refused";
      refusal: Refusal;
      denial?: Pick<HarnessPolicyBlockRecord, "reason" | "classification">;
    })
) & {
  /** Parsed from the row's JSON text; absent when unknown, as for an upload. */
  arguments?: Record<string, unknown>;
  /** The desk keeps these arguments as an upload, which it never serves. */
  argsInBlob?: true;
};

export interface HoldGate extends Pick<DurableToolCallLedger, "settle"> {
  /** Read the snapshot returned alongside this connector, not a second lookup. */
  resolvedHold(connector: WebConnector): ConnectorHold | undefined;
  /**
   * Revalidate ownership and record the whole batch atomically: its ids, or
   * why the ledger refused it (`no_hold` once the hold is gone).
   */
  recordBatch(leaseId: string, calls: HeldCall[]): Promise<string[] | Refusal>;
  /** Record the calls the endpoint refused, each with the endpoint's reason. */
  refuse(calls: Array<HeldCall & { refusal: Refusal }>): Promise<void>;
}

/**
 * How a turn reads back the calls its lease recorded, with their arguments,
 * wherever they were forwarded: during the turn and after its lease ends.
 */
export interface TurnCalls {
  forTurn(
    lease: { leaseId: string; generation: number },
    turnId: string,
  ): Promise<HeldRow[]>;
}

export function heldWindow(connector: WebConnector, hold?: ConnectorHold) {
  if (
    !hold ||
    hold.connectorId !== connector.connectorId ||
    hold.serverId !== connector.serverId ||
    !hold.leaseId ||
    !hold.turnId ||
    (hold.status !== "active" && hold.status !== "held")
  )
    return;
  return {
    turnId: hold.turnId,
    runId: hold.runId,
    approve: webTurnApprover(
      hold.approval,
      hold.approval.policy
        ? {
            snapshots: { [connector.serverId]: hold.approval.policy },
            serverOf: () => connector.serverId,
          }
        : undefined,
    ),
  };
}

export function heldCall(
  connectorId: string,
  snapshot: ConnectorHold | undefined,
  call: RpcRequest,
  userId?: string,
) {
  const hold = snapshot?.connectorId === connectorId ? snapshot : undefined;
  const params = paramsOf(call);
  return {
    connectorId,
    leaseId: hold?.leaseId,
    turnId: hold?.turnId,
    runId: hold?.runId,
    held: hold?.status === "held",
    jsonrpcId: call.id,
    toolName: typeof params.name === "string" ? params.name : "",
    arguments: params.arguments ?? {},
    toolUseId: toolUseIdOf(params),
    userId,
  };
}
