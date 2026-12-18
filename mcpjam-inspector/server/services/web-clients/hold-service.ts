import {
  decideToolPolicyFromSnapshot,
  TOOL_POLICY_DECISION_REASONS,
} from "@mcpjam/sdk/contract";
import { z } from "zod";
import type { WebClientService } from "./backend-connector-resolver.js";
import type { ConnectorHold, HeldCall, HoldGate } from "./hold-gate.js";
import { frontDeskNames, type Refusal } from "./front-desk.js";
import { grantHold } from "./lease-service.js";
import { isRecord } from "./forwarding-wire.js";
import { hashPayload, type DurableToolCallLedger } from "./tool-call-ledger.js";

const id = z.string().min(1);
export const resolvedHold = grantHold
  .extend({
    leaseId: id,
    turnId: id,
    runId: id,
    held: z.boolean(),
  })
  .transform(({ held, ...hold }): ConnectorHold => ({
    ...hold,
    status: held ? "held" : "active",
  }));

const row = z.object({
  id,
  leaseId: id.optional(),
  held: z.boolean().optional(),
  argsJson: z.string().optional(),
  turnId: id.optional(),
  runId: id.optional(),
  connectorId: id,
  jsonrpcId: z.string(),
  toolName: z.string(),
  toolUseId: id.optional(),
  argsHash: id,
  forwardedAt: id,
  settledAt: id.optional(),
  resultHash: id.optional(),
  upstreamStatus: z.number().optional(),
});
const forwarded = row.extend({
  state: z.enum(["forwarded", "result", "error", "lost"]),
});
const refused = row.extend({
  state: z.literal("refused"),
  refusal: z.enum(frontDeskNames.refusal),
  denial: z
    .object({
      reason: z.enum(TOOL_POLICY_DECISION_REASONS),
      classification: z.enum(["readOnly", "destructive", "unknown"]),
    })
    .optional(),
});
const rows = z.array(z.discriminatedUnion("state", [forwarded, refused]));
const historyPage = z.object({ entries: rows, cursor: z.string().nullable() });

/** Missing arguments are unknown, not a call with an empty input. */
export function receiptArguments(argsJson: string | undefined) {
  if (argsJson === undefined) return {};
  const value: unknown = JSON.parse(argsJson);
  if (!isRecord(value)) throw new Error("Invalid tool call arguments.");
  return { arguments: value };
}

export function serviceCalls(
  service: WebClientService,
): Pick<HoldGate, "forTurn"> {
  return {
    async forTurn(leaseId, turnId) {
      const result: z.infer<typeof rows> = [];
      let cursor: string | null = null;
      do {
        const page = historyPage.parse(
          await service.read({
            action: "webToolCallPage",
            turnId,
            ...(cursor === null ? {} : { cursor }),
          }),
        );
        for (const row of page.entries) {
          if (row.leaseId !== leaseId || row.turnId !== turnId) continue;
          const { argsJson, ...receipt } = row;
          result.push({ ...receipt, ...receiptArguments(argsJson) });
        }
        cursor = page.cursor;
      } while (cursor !== null);
      return result;
    },
  };
}

/** A policy denial's reason and classification, from the hold's own snapshot. */
function policyDenial(hold: ConnectorHold | undefined, call: HeldCall) {
  const snapshot = hold?.approval.policy;
  const decision =
    snapshot &&
    decideToolPolicyFromSnapshot({ snapshot, toolName: call.toolName });
  if (!decision || decision.allowed) return {};
  const { reason, classification } = decision;
  return { denial: { reason, classification } };
}

export function serviceGate(
  service: WebClientService,
  ledger: DurableToolCallLedger,
  hold: ConnectorHold | undefined,
): HoldGate {
  async function record(calls: Array<HeldCall & { refusal?: Refusal }>) {
    const connectorId = calls[0]?.connectorId;
    if (!connectorId || calls.some((c) => c.connectorId !== connectorId))
      throw new Error("A call batch needs one connector.");
    const batch = calls.map((call) => ({
      jsonrpcId: String(call.jsonrpcId),
      toolName: call.toolName,
      ...(call.toolUseId ? { toolUseId: call.toolUseId } : {}),
      argsHash: hashPayload(call.arguments),
      argsJson: JSON.stringify(call.arguments),
      // The endpoint's own reason; a policy denial carries its classification.
      ...(call.refusal ? { refusal: call.refusal } : {}),
      ...(call.refusal === "policy_denied" ? policyDenial(hold, call) : {}),
    }));
    return rows.parse(
      await service.apply({
        action: "recordBatch",
        connectorId,
        ...(hold ? { leaseId: hold.leaseId } : {}),
        calls: batch,
      }),
    );
  }
  return {
    ...serviceCalls(service),
    resolvedHold: () => hold,
    settle: ledger.settle,
    async refuse(calls) {
      await record(calls);
    },
    async recordBatch(leaseId, calls) {
      if (!hold || hold.leaseId !== leaseId) return "no_hold";
      const result = await record(calls);
      const ours = (r: (typeof result)[number]) =>
        r.connectorId === hold.connectorId &&
        r.leaseId === leaseId &&
        r.turnId === hold.turnId &&
        r.runId === hold.runId;
      if (
        result.length === calls.length &&
        result.every(
          (r, i) =>
            r.state === "forwarded" &&
            ours(r) &&
            r.jsonrpcId === String(calls[i].jsonrpcId) &&
            r.toolName === calls[i].toolName &&
            r.argsHash === hashPayload(calls[i].arguments),
        )
      )
        return result.map((r) => r.id);
      // An oversized sibling can refuse a whole batch before dispatch.
      await Promise.all(
        result.flatMap((r) =>
          r.state === "forwarded" && ours(r)
            ? [ledger.settle(r.id, { state: "error" })]
            : [],
        ),
      );
      // The ledger's own reason; rows under another hold mean this one is gone.
      const refused = result.find((r) => r.state === "refused");
      if (refused?.state === "refused") return refused.refusal;
      return result.every(ours) ? "not_recorded" : "no_hold";
    },
  };
}
