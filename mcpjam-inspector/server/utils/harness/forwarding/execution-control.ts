import { z } from "zod";
import { getConvexHttpUrl } from "../../computers/control-plane-client.js";
import {
  requireServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "../../../services/service-credential.js";

const commonOwner = {
  userId: z.string().min(1),
  serverId: z.string().min(1),
  connectionId: z.string().optional(),
};
export const forwardingOwnerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("chat"),
      ...commonOwner,
      harnessSessionId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("run"),
      ...commonOwner,
      sandboxRowId: z.string().min(1),
      owner: z.discriminatedUnion("kind", [
        z
          .object({ kind: z.literal("eval"), iterationId: z.string().min(1) })
          .strict(),
        z
          .object({ kind: z.literal("journey"), attemptId: z.string().min(1) })
          .strict(),
      ]),
    })
    .strict(),
]);
export type ForwardingOwner = z.infer<typeof forwardingOwnerSchema>;
export type ExecutionOutcome =
  | "success"
  | "tool_error"
  | "protocol_error"
  | "input_required"
  | "refused"
  | "denied"
  | "expired"
  | "cancelled"
  | "incomplete";
export type Settlement = {
  outcome: ExecutionOutcome;
  resultJson?: string;
  truncated?: boolean;
};
export type ExecutionIntent = {
  invocationKey: string;
  policyDigest?: string;
  nativeToolCallId?: string;
  turnId: string;
  rpcId?: string | number;
  continuation?: { executionId: string; operationId: string; round: number };
  method: string;
  paramsJson: string;
  expiresAt: number;
};
const state = z.enum(["prepared", "dispatched", "settled"]);
const prepared = z.object({
  executionId: z.string(),
  state,
  replayed: z.boolean(),
  requireToolApproval: z.boolean(),
  /** The approval the user gave at the runtime's own prompt was bound to this request. */
  approved: z.boolean().optional(),
});
const payload = z
  .object({
    json: z.string().nullable(),
    url: z.string().nullable(),
    bytes: z.number(),
    truncated: z.boolean(),
  })
  .nullable();
const receipt = z.object({
  _id: z.string(),
  method: z.string(),
  turnId: z.string(),
  params: payload,
  authority: z.object({
    userId: z.string(),
    projectId: z.string(),
    sessionId: z.string(),
    serverId: z.string(),
    accountId: z.string(),
  }),
  state,
  outcome: z.string().optional(),
  result: payload,
  complete: z.boolean(),
  approval: z
    .object({
      nonceHash: z.string(),
      approvalId: z.string().optional(),
      expiresAt: z.number(),
      state: z.string(),
    })
    .optional(),
});
const approval = z.object({
  nonceHash: z.string(),
  expiresAt: z.number(),
  state: z.string(),
});
const claimed = z.object({ dispatch: z.boolean(), state });
const settled = z.object({ replayed: z.boolean(), adopted: z.boolean() });

export class ExecutionControlError extends Error {
  /** `reason` is the control plane's own refusal code, when it sent one. */
  constructor(
    readonly code: string,
    readonly reason?: string,
  ) {
    super(`Forwarding execution refused (${code}).`);
    this.name = "ExecutionControlError";
  }
}

const refusalBody = z.object({ code: z.string().regex(/^[a-z_]{1,80}$/) });

async function refusalReason(response: Response): Promise<string | undefined> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // A refusal without a JSON body still refuses; only its reason is unknown.
    return undefined;
  }
  const parsed = refusalBody.safeParse(body);
  return parsed.success ? parsed.data.code : undefined;
}

/** One trusted service connection; neither credential is sent to the upstream MCP server. */
export function createExecutionControl(args: {
  owner: ForwardingOwner;
  token?: string;
  widgetParentId?: string;
  retainedParent?: {toolCallId: string; turnId: string; scopeDigest: string};
  baseUrl?: string;
  fetch?: typeof fetch;
}) {
  if (Number(!!args.token) + Number(!!args.widgetParentId) + Number(!!args.retainedParent) > 1) throw new ExecutionControlError("ambiguous_parent");
  async function post<T>(
    operation: object,
    schema: z.ZodType<T>,
    mode: "grant" | "owner" | "settle" = "grant",
  ): Promise<T> {
    if (mode === "grant" && !args.token && !args.widgetParentId && !args.retainedParent)
      throw new ExecutionControlError("grant_unavailable");
    const body = mode === "settle"
        ? { operation }
        : {
            owner: args.owner,
            ...(mode === "grant"
              ? args.retainedParent ? {retainedParent: args.retainedParent} : args.widgetParentId
                ? { widgetParentId: args.widgetParentId }
                : { token: args.token }
              : {}),
            operation,
          };
    return requestExecutionControl(body, schema, args);
  }
  return {
    widgetScope: () =>
      post(
        { kind: "authorize" },
        z.object({
          projectId: z.string(),
          organizationId: z.string(),
          turnId: z.string(),
          expiresAt: z.number(),
          hostConfig: z.record(z.string(), z.unknown()),
          chatSessionId: z.string().optional(),
        }),
      ),
    bindPolicy: (turnId: string, policyDigest: string) =>
      post(
        { kind: "bind_policy", turnId, policyDigest },
        z.object({ bound: z.literal(true) }),
        "owner",
      ),
    authorize: () =>
      post(
        { kind: "authorize" },
        z.object({
          userId: z.string(),
          externalId: z.string(),
          organizationId: z.string(),
          projectId: z.string(),
          expiresAt: z.number(),
          turnId: z.string().min(1),
          policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
          chatSessionId: z.string().nullable().optional(),
          // The grant's user's job token for this request. An older backend
          // sends none, and a malformed one falls back the same way.
          credentials: z
            .object({ bearer: z.string().min(1), bearerExpiresAt: z.number() })
            .optional()
            .catch(undefined),
        }),
      ),
    turnApprovals: (turnId: string) =>
      post({ kind: "turn_approvals", turnId }, z.array(receipt), "owner"),
    /** The user approved this ACP call at the runtime's prompt: bind one request to it. */
    recordApproval: (
      turnId: string,
      acpToolCallId: string,
      toolName: string,
      argsDigest: string,
    ) =>
      post(
        { kind: "record_approval", turnId, acpToolCallId, toolName, argsDigest },
        z.union([
          z.object({ recorded: z.literal(true) }),
          z.object({ recorded: z.literal(false), reason: z.string() }),
        ]),
        "owner",
      ),
    voidApprovals: (turnId: string, acpToolCallId?: string) =>
      post(
        { kind: "void_approvals", turnId, ...(acpToolCallId ? { acpToolCallId } : {}) },
        z.object({ voided: z.number() }),
        "owner",
      ),
    nativeResult: (turnId: string, nativeToolCallId: string) =>
      post(
        { kind: "native_result", turnId, nativeToolCallId },
        receipt,
        "owner",
      ),
    approvalContext: (executionId: string) =>
      post({ kind: "approval_context", executionId }, receipt, "owner"),
    answerApproval: (
      executionId: string,
      nonceHash: string,
      decision: "approved" | "denied" | "cancelled",
    ) =>
      post(
        { kind: "answer_approval", executionId, nonceHash, decision },
        approval,
        "owner",
      ),
    prepare: (intent: ExecutionIntent) =>
      post({ kind: "prepare", ...intent }, prepared),
    /** The client cancelled this request: it never runs, even if it arrives later. */
    cancel: (turnId: string, rpcId: string | number) =>
      post(
        { kind: "cancel", turnId, rpcId },
        z.object({ cancelled: z.number() }),
      ),
    read: (executionId: string) => post({ kind: "read", executionId }, receipt),
    requestApproval: (
      executionId: string,
      nonceHash: string,
      expiresAt: number,
      approvalId?: string,
    ) =>
      post(
        {
          kind: "request_approval",
          executionId,
          nonceHash,
          expiresAt,
          approvalId,
        },
        approval,
      ),
    decideApproval: (
      executionId: string,
      nonceHash: string,
      decision: "approved" | "denied" | "cancelled",
    ) =>
      post(
        { kind: "decide_approval", executionId, nonceHash, decision },
        approval,
      ),
    claim: (executionId: string, dispatchKey: string) =>
      post({ kind: "claim", executionId, dispatchKey }, claimed),
    settle: (
      executionId: string,
      dispatchKey: string | undefined,
      result: Settlement,
    ) =>
      post(
        {
          kind: "settle",
          executionId,
          ...(dispatchKey ? { dispatchKey } : {}),
          ...result,
        },
        settled,
        "settle",
      ),
  };
}
export type ExecutionControl = ReturnType<typeof createExecutionControl>;

export async function requestExecutionControl<T>(request: object, schema: z.ZodType<T>, args: { baseUrl?: string; fetch?: typeof fetch } = {}): Promise<T> {
  const transport = args.fetch ?? fetch;
  const base = args.baseUrl ?? getConvexHttpUrl();
  if (!base) throw new ExecutionControlError("control_unavailable");
  const url = new URL("/internal/v1/harness-forwarding/executions", base);
  const credential = requireServiceCredential("Native MCP forwarding");
  const body = JSON.stringify(request);
    if (Buffer.byteLength(body) > 8 * 1024 * 1024)
      throw new ExecutionControlError("evidence_too_large");
    const response = await transport(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: credential,
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new ExecutionControlError(
        `control_${response.status}`,
        await refusalReason(response),
      );
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success)
      throw new ExecutionControlError("invalid_control_response");
    return parsed.data;
}
