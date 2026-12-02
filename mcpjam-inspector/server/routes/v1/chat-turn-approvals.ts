import type { Context, Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import type { ModelMessage } from "ai";
import { resolveWebAuthorizedHarnessStrategy } from "../../utils/harness/harness-proxy-strategy.js";
import { parseWithSchema } from "../web/errors.js";
import { chatSessionClient } from "./chat-sessions.js";
import { v1Error, v1Resource } from "./envelope.js";

type ApprovalView = {
  turnId: string;
  sessionId: string;
  status: string;
  expiresAt: number;
  calls: Array<{
    approvalId: string;
    toolCallId: string;
    toolName: string;
    argumentsDigest: string;
    argumentsPreview: string;
    decision: "allow" | "deny" | null;
  }>;
};
export type ApiApprovalResume = {
  status: "claimed";
  executionOwnerToken: string;
  turnId: string;
  sessionId: string;
  resumeRequestJson: string;
  hostConfigId: string;
  calls: Array<{
    approvalId: string;
    toolCallId: string;
    toolName: string;
    inputJson: string;
    approved: boolean;
  }>;
};

const getApproval = makeFunctionReference<
  "query",
  { turnId: string },
  ApprovalView | null
>("apiTurnApprovals:get");
const decisionSchema = z.strictObject({
  approvalId: z.string().min(1).max(4096),
  argumentsDigest: z.string().regex(/^[0-9a-f]{64}$/),
  responseKey: z.string().trim().min(1).max(200),
  decision: z.enum(["allow", "deny"]),
});
const respond = makeFunctionReference<
  "mutation",
  z.infer<typeof decisionSchema> & { turnId: string },
  { outcome: "conflict" | "expired" | "pending" | "duplicate" | "ready" }
>("apiTurnApprovals:respond");
const claim = makeFunctionReference<
  "mutation",
  { turnId: string },
  | Omit<ApiApprovalResume, "turnId">
  | { status: "unavailable" | "expired" | "invalid_checkpoint" }
>("apiTurnApprovals:claimContinuation");

/** A pending vendor call can retain its old connection across an Inspector restart. */
export function durableApprovalProxyError(c: Context): Response | undefined {
  const proxy = resolveWebAuthorizedHarnessStrategy();
  if (proxy.plane === "web-authorized" && proxy.mode === "direct") return;
  return v1Error(
    c,
    "FEATURE_NOT_SUPPORTED",
    "Durable approvals need a public HTTPS Inspector with a matching backend session grant. Configure the hosted endpoint and try again.",
    { reason: "DURABLE_APPROVAL_PROXY_UNAVAILABLE" },
  );
}

export async function readApiApproval(c: Context, turnId: string) {
  return (await chatSessionClient(c)).query(getApproval, { turnId });
}

export function approvalMessages(resume: ApiApprovalResume): ModelMessage[] {
  return [
    {
      role: "assistant",
      content: resume.calls.flatMap((call) => [
        {
          type: "tool-call" as const,
          toolName: call.toolName,
          toolCallId: call.toolCallId,
          input: JSON.parse(call.inputJson),
        },
        {
          type: "tool-approval-request" as const,
          approvalId: call.approvalId,
          toolCallId: call.toolCallId,
        },
      ]),
    },
    {
      role: "tool",
      content: resume.calls.map((call) => ({
        type: "tool-approval-response",
        approvalId: call.approvalId,
        approved: call.approved,
      })),
    },
  ];
}

export function registerApiApprovals(
  router: Hono,
  resumeTurn: (c: Context, resume: ApiApprovalResume) => Promise<Response>,
) {
  router.get("/chat-sessions/turns/:turnId/approvals", async (c) => {
    const state = await readApiApproval(c, c.req.param("turnId"));
    return state
      ? v1Resource(c, state)
      : v1Error(c, "NOT_FOUND", "No approval is available for this turn.");
  });
  router.post("/chat-sessions/turns/:turnId/approvals", async (c) => {
    const turnId = c.req.param("turnId");
    const input = parseWithSchema(decisionSchema, await c.req.json());
    const client = await chatSessionClient(c);
    const decision = await client.mutation(respond, { ...input, turnId });
    if (decision.outcome === "conflict" || decision.outcome === "expired")
      return v1Error(
        c,
        "CONFLICT",
        "This decision no longer matches the pending call. Read the turn's approvals before retrying.",
      );
    const state = await client.query(getApproval, { turnId });
    if (!state)
      return v1Error(c, "NOT_FOUND", "No approval is available for this turn.");
    if (
      state.status !== "paused" ||
      state.calls.some((call) => call.decision === null)
    )
      return v1Resource(
        c,
        state,
        state.status === "paused" || state.status === "active" ? 202 : 200,
      );
    // Keep the accepted decision paused if this worker cannot resume it.
    // Replaying with the same key can claim it on a correctly configured worker.
    const unavailable = durableApprovalProxyError(c);
    if (unavailable) return unavailable;
    const continuation = await client.mutation(claim, { turnId });
    if (continuation.status === "claimed")
      return resumeTurn(c, { ...continuation, turnId });
    if (continuation.status === "unavailable")
      return v1Resource(c, await client.query(getApproval, { turnId }), 202);
    return v1Error(
      c,
      "CONFLICT",
      "The saved runtime can no longer resume this turn. Start a new turn.",
    );
  });
}

const markUnknown = makeFunctionReference<
  "mutation",
  { turnId: string; executionOwnerToken: string },
  null
>("apiTurnApprovals:markUnknown");

export async function verifyResumedCalls(
  c: Context,
  resume: ApiApprovalResume,
  spans: ReadonlyArray<{
    toolCallId?: string;
    status?: string;
  }>,
): Promise<Response | undefined> {
  const uncertain = resume.calls.filter(
    (call) =>
      call.approved &&
      !spans.some(
        (span) => span.toolCallId === call.toolCallId && span.status === "ok",
      ),
  );
  if (!uncertain.length) return;
  await (
    await chatSessionClient(c)
  ).mutation(markUnknown, {
    turnId: resume.turnId,
    executionOwnerToken: resume.executionOwnerToken,
  });
  return v1Error(
    c,
    "CONFLICT",
    "The runtime could not verify the outcome of an approved call. Check the upstream service before starting another turn.",
    {
      reason: "TOOL_OUTCOME_UNKNOWN",
      turnId: resume.turnId,
      toolCallIds: uncertain.map((call) => call.toolCallId),
    },
  );
}
