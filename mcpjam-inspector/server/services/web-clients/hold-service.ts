import {
  decideToolPolicyFromSnapshot,
  TOOL_POLICY_DECISION_REASONS,
} from "@mcpjam/sdk/contract";
import { z } from "zod";
import type { WebClientService } from "./backend-connector-resolver.js";
import type {
  ConnectorHold,
  HeldCall,
  HeldRow,
  HoldGate,
  TurnCalls,
} from "./hold-gate.js";
import { frontDeskNames, type Refusal } from "./front-desk.js";
import { grantHold } from "./lease-service.js";
import { isRecord, MAX_REQUEST_BYTES } from "./forwarding-wire.js";
import { hashPayload, type DurableToolCallLedger } from "./tool-call-ledger.js";

/** Arguments up to this many UTF-8 bytes go inline as JSON text. */
export const ARGS_INLINE_BYTES = 192 * 1024;
/** Above it, an upload, up to the endpoint's own request limit. */
export const ARGS_MAX_BYTES = MAX_REQUEST_BYTES;
const UPLOAD_TIMEOUT_MS = 120_000;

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
  // Arguments kept as an upload, which the desk never serves.
  argsBytes: z.number().optional(),
  argsInBlob: z.literal(true).optional(),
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

/** Who may read a turn's calls: the lease's actor, in the lease's project. */
export type TurnOwner = { projectId: string; actorUserId: string };

/**
 * A turn's own calls with their arguments, read through its lease: the
 * front desk answers the lease's actor in its project, also after the lease
 * ends. Run-owned arguments come back here and nowhere else.
 */
export function serviceCalls(
  service: WebClientService,
  owner: TurnOwner,
): TurnCalls {
  return {
    async forTurn({ leaseId, generation }, turnId) {
      const result: HeldRow[] = [];
      let cursor: string | null = null;
      do {
        const page = historyPage.parse(
          await service.read({
            action: "turnCallPage",
            actorUserId: owner.actorUserId,
            scope: { projectId: owner.projectId, leaseId, generation, turnId },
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

const uploadGrant = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    uploadUrl: z.string().url(),
    // Tags the upload with its lease, so the desk can sweep one no row took.
    contentType: z.string().min(1).optional(),
  }),
  z.object({ ok: z.literal(false), reason: z.literal("no_hold") }),
]);
const uploaded = z.object({ storageId: id });

type RecordedCall = HeldCall & { refusal?: Refusal };
/** How `recordBatch` takes a call's arguments, or why it takes none. */
type ArgsForm =
  | { argsJson: string }
  | { argsBlob: { storageId: string; bytes: number } }
  | { refusal: "no_hold" };
/** A call with its arguments as the JSON text MCPJam records, and its size. */
type Measured = { call: RecordedCall; json: string; bytes: number };

function measure(call: RecordedCall): Measured {
  const json = JSON.stringify(call.arguments);
  return { call, json, bytes: Buffer.byteLength(json) };
}

/**
 * The gate an endpoint applies on one connector: the hold the connector read
 * returned, and the backend's ledger. `upload` posts a large call's
 * arguments to the URL the front desk returns for it.
 */
export function serviceGate(
  service: WebClientService,
  ledger: DurableToolCallLedger,
  hold: ConnectorHold | undefined,
  upload: typeof fetch = fetch,
): HoldGate {
  /**
   * JSON text up to 192 KiB. Above it, an upload made for this lease, one
   * per call: the front desk keeps an upload only on the call that names it.
   * With no hold to upload for, the call is refused no_hold, which alone may
   * leave its arguments out.
   */
  async function argsForm({ call, json, bytes }: Measured): Promise<ArgsForm> {
    if (bytes <= ARGS_INLINE_BYTES) return { argsJson: json };
    if (!hold || call.refusal === "no_hold") return { refusal: "no_hold" };
    const grant = uploadGrant.parse(
      await service.apply({
        action: "argsUploadUrl",
        connectorId: call.connectorId,
        leaseId: hold.leaseId,
      }),
    );
    if (!grant.ok) return { refusal: "no_hold" };
    const reply = await upload(grant.uploadUrl, {
      method: "POST",
      redirect: "error",
      // Exactly as the desk names it; a desk that names none takes JSON.
      headers: { "content-type": grant.contentType ?? "application/json" },
      body: json,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!reply.ok)
      throw new Error(
        `The tool call's arguments were not uploaded: HTTP ${reply.status}.`,
      );
    const { storageId } = uploaded.parse(await reply.json());
    return { argsBlob: { storageId, bytes } };
  }
  async function send(batch: Array<{ call: RecordedCall; form: ArgsForm }>) {
    return rows.parse(
      await service.apply({
        action: "recordBatch",
        connectorId: batch[0]?.call.connectorId,
        ...(hold ? { leaseId: hold.leaseId } : {}),
        calls: batch.map(({ call, form }) => {
          const refusal = "refusal" in form ? form.refusal : call.refusal;
          const args = "refusal" in form ? {} : form;
          return {
            jsonrpcId: String(call.jsonrpcId),
            toolName: call.toolName,
            ...(call.toolUseId ? { toolUseId: call.toolUseId } : {}),
            argsHash: hashPayload(call.arguments),
            ...args,
            // The endpoint's own reason; a policy denial carries its classification.
            ...(refusal ? { refusal } : {}),
            ...(refusal === "policy_denied" ? policyDenial(hold, call) : {}),
          };
        }),
      }),
    );
  }
  async function record(calls: Measured[]) {
    const connectorId = calls[0]?.call.connectorId;
    if (!connectorId || calls.some((c) => c.call.connectorId !== connectorId))
      throw new Error("A call batch needs one connector.");
    const forms = await Promise.allSettled(calls.map(argsForm));
    const failed = forms.find((form) => form.status === "rejected");
    const made = calls.flatMap(({ call }, index) => {
      const form = forms[index];
      if (form.status !== "fulfilled") return [];
      // Nothing else finds an upload no call names, so when one upload
      // failed, the calls whose arguments did go up are recorded, refused.
      const refusal = call.refusal ?? (failed ? "not_recorded" : undefined);
      return [
        {
          call: { ...call, ...(refusal ? { refusal } : {}) },
          form: form.value,
        },
      ];
    });
    if (!failed) return send(made);
    if (made.length > 0) await send(made);
    throw failed.reason;
  }
  return {
    resolvedHold: () => hold,
    settle: ledger.settle,
    async refuse(calls) {
      // Arguments no form carries can't be recorded; the vendor still hears why.
      const recordable = calls
        .map(measure)
        .filter((c) => c.bytes <= ARGS_MAX_BYTES);
      if (recordable.length > 0) await record(recordable);
    },
    async recordBatch(leaseId, calls) {
      if (!hold || hold.leaseId !== leaseId) return "no_hold";
      const measured = calls.map(measure);
      if (measured.some((c) => c.bytes > ARGS_MAX_BYTES)) return "not_recorded";
      const result = await record(measured);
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
      // A sibling the desk refused (its upload no longer held, or arguments
      // in a form it doesn't keep) stops the whole batch before dispatch.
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
