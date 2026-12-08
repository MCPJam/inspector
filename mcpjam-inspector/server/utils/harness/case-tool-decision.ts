import { createHash } from "node:crypto";
import { partialArgumentsMatch, toolApprovalsSchema } from "@mcpjam/sdk/contract";
import { z } from "zod";
import { logger } from "../logger.js";
import { canonicalJson } from "../tool-approval-token.js";
import { getServiceCredential, INSPECTOR_SERVICE_TOKEN_HEADER } from "../../services/service-credential.js";
import type { JsonRpcBridgeOptions } from "../../services/mcp-http-bridge.js";
import type { SealedHarnessProxyPolicy } from "./harness-proxy-policy-seal.js";
import type { HarnessMcpProxyClaims } from "./harness-proxy-token.js";

export const caseToolScopeSchema = z.object({
  iterationId: z.string().min(1),
  attemptId: z.string().min(1).optional(),
  serverName: z.string().optional(),
  rules: toolApprovalsSchema,
  requireToolApproval: z.boolean(),
});

export type CaseToolScope = z.infer<typeof caseToolScopeSchema>;

export function caseToolRequiresDecision(scope: CaseToolScope, tool: string) {
  return scope.requireToolApproval || scope.rules.some((rule) =>
    rule.tool === tool && (rule.server === undefined || rule.server === scope.serverName));
}

const resultSchema = z.object({
  answer: z.enum(["approved", "denied", "refused"]),
  replayed: z.boolean(),
  ruleIndex: z.number().int().nonnegative().optional(),
});

type ConsumeArgs = {
  scope: CaseToolScope;
  userId?: string;
  authorization?: string;
  projectId: string;
  turnId: string;
  serverId: string;
  tool: string;
  invocationId: string | number;
  input: unknown;
  signal?: AbortSignal;
};

export function caseToolInvocationId(
  { turnId, serverId, invocationId, tool, input }: Pick<ConsumeArgs, "turnId" | "serverId" | "invocationId" | "tool" | "input">,
) {
  return createHash("sha256").update(canonicalJson([turnId, serverId, invocationId, tool, input])).digest("hex");
}

export async function consumeCaseToolDecision(args: ConsumeArgs) {
  const { scope, userId, projectId, tool, input } = args;
  const orderedMatchingRules = scope.rules.flatMap((rule, index) =>
    rule.tool === tool &&
    (rule.server === undefined || rule.server === scope.serverName) &&
    (rule.arguments === undefined || partialArgumentsMatch(rule.arguments, input))
      ? [index] : []);
  const invocationId = caseToolInvocationId(args);
  const base = process.env.CONVEX_HTTP_URL;
  const service = getServiceCredential();
  if (!base || !service) return;
  const timeout = AbortSignal.timeout(5_000);
  try {
    const response = await fetch(new URL("/internal/harness/case-tool-decision", base), {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: service,
        ...(args.authorization ? { authorization: args.authorization } : {}),
      },
      body: JSON.stringify({
        iterationId: scope.iterationId, attemptId: scope.attemptId, userId, projectId,
        invocationId, orderedMatchingRules,
      }),
      signal: args.signal ? AbortSignal.any([args.signal, timeout]) : timeout,
    });
    if (!response.ok) {
      logger.warn("[harness] case tool decision unavailable", { status: response.status });
      return;
    }
    const parsed = resultSchema.safeParse(await response.json());
    if (parsed.success) return { ...parsed.data, matched: orderedMatchingRules.length > 0 };
    logger.warn("[harness] invalid case tool decision");
  } catch (error) {
    logger.warn("[harness] case tool decision failed", { error: error instanceof Error ? error.name : "unknown" });
  }
}

export function proxyCaseToolApproval(
  sealed: SealedHarnessProxyPolicy | null,
  { userId, projectId, serverId }: HarnessMcpProxyClaims,
  turnId: string | undefined,
): JsonRpcBridgeOptions["caseApproval"] {
  if (sealed?.refuseUnattendedTools) return async () => "refused";
  const scope = sealed?.caseToolScope;
  if (!scope) return;
  return async (call) => {
    if (call.serverId !== serverId) return "refused";
    if (!caseToolRequiresDecision(scope, call.toolName)) return;
    if (!turnId || call.invocationId === null) return "refused";
    const decision = await consumeCaseToolDecision({
      ...call, scope, userId, projectId, turnId, tool: call.toolName,
      invocationId: call.invocationId,
    });
    if (decision?.answer === "denied") return "denied";
    return decision?.answer === "approved" && !decision.replayed ? undefined : "refused";
  };
}
