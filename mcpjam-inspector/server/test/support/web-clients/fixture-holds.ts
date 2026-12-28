import type {
  ConnectorHold,
  HeldCall,
  HoldGate,
  TurnCalls,
} from "../../../services/web-clients/hold-gate.js";
import {
  createInMemoryToolCallLedger,
  hashPayload,
} from "../../../services/web-clients/tool-call-ledger.js";

export function fixtureHolds() {
  const holds = new Map<string, ConnectorHold>();
  const rows = new Map<string, HeldCall>();
  const refused: Array<Parameters<HoldGate["refuse"]>[0][number]> = [];
  const ledger = createInMemoryToolCallLedger();
  const gate: HoldGate & TurnCalls = {
    resolvedHold: (connector) => holds.get(connector.connectorId),
    async refuse(calls) {
      refused.push(...calls);
    },
    async recordBatch(leaseId, calls) {
      for (const call of calls) {
        const current = holds.get(call.connectorId);
        if (
          !current ||
          current.leaseId !== leaseId ||
          current.turnId !== call.turnId
        )
          return "no_hold";
      }
      return calls.map((call) => {
        const {
          connectorId,
          turnId,
          runId,
          jsonrpcId,
          toolName,
          toolUseId,
          userId,
        } = call;
        const entry = ledger.forwarded({
          connectorId,
          turnId,
          runId,
          jsonrpcId,
          toolName,
          toolUseId,
          userId,
          argsHash: hashPayload(call.arguments),
        });
        rows.set(entry.id, {
          ...call,
          held: holds.get(connectorId)?.status === "held",
        });
        return entry.id;
      });
    },
    async settle(id, outcome) {
      ledger.settle(id, outcome);
    },
    async forTurn({ leaseId }, turnId) {
      return ledger
        .forTurn(turnId)
        .filter((entry) => rows.get(entry.id)?.leaseId === leaseId);
    },
  };
  return { gate, holds, rows, refused, ledger };
}
