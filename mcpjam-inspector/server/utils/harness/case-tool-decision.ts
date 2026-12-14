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
  gatedTools: z.array(z.string().min(1)).max(20).optional(),
  rules: toolApprovalsSchema.optional(),
  requireToolApproval: z.boolean(),
});

export type CaseToolScope = z.infer<typeof caseToolScopeSchema>;

export function caseToolRequiresDecision(scope: CaseToolScope, tool: string) {
  if (scope.requireToolApproval) return true;
  if (scope.gatedTools) return scope.gatedTools.includes(tool);
  if (scope.rules) {
    return scope.rules.some(
      (rule) =>
        rule.tool === tool &&
        (rule.server === undefined || rule.server === scope.serverName),
    );
  }
  return true;
}

const resultSchema = z.object({
  answer: z.enum(["approved", "denied", "refused", "unmanaged"]),
  replayed: z.boolean(),
  ruleIndex: z.number().int().nonnegative().optional(),
  matched: z.boolean().optional(),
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
  const orderedMatchingRules = scope.rules
    ? scope.rules.flatMap((rule, index) =>
        rule.tool === tool &&
        (rule.server === undefined || rule.server === scope.serverName) &&
        (rule.arguments === undefined || partialArgumentsMatch(rule.arguments, input))
          ? [index]
          : [],
      )
    : undefined;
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
        iterationId: scope.iterationId,
        attemptId: scope.attemptId,
        userId,
        projectId,
        invocationId,
        ...(orderedMatchingRules
          ? { orderedMatchingRules }
          : {
              call: {
                ...(scope.serverName !== undefined
                  ? { serverName: scope.serverName }
                  : {}),
                tool,
                ...(input !== undefined ? { input } : {}),
                requireToolApproval: scope.requireToolApproval,
              },
            }),
      }),
      signal: args.signal ? AbortSignal.any([args.signal, timeout]) : timeout,
    });
    if (!response.ok) {
      logger.warn("[harness] case tool decision unavailable", { status: response.status });
      return;
    }
    const parsed = resultSchema.safeParse(await response.json());
    if (parsed.success) {
      return {
        ...parsed.data,
        matched:
          parsed.data.matched ??
          (orderedMatchingRules
            ? orderedMatchingRules.length > 0
            : parsed.data.ruleIndex !== undefined),
      };
    }
    logger.warn("[harness] invalid case tool decision");
  } catch (error) {
    logger.warn("[harness] case tool decision failed", { error: error instanceof Error ? error.name : "unknown" });
  }
}

/** Bound the proxy credential size without changing exact tool-name matching. */
export function preapprovedToolDigest(toolName: string): string {
  return createHash("sha256").update(toolName, "utf16le").digest("base64url");
}

export function proxyCaseToolApproval(
  sealed: SealedHarnessProxyPolicy | null,
  { userId, projectId, serverId }: HarnessMcpProxyClaims,
  turnId: string | undefined,
): JsonRpcBridgeOptions["caseApproval"] {
  const restriction = sealed?.refuseUnattendedTools;
  if (restriction) {
    return async (call) =>
      restriction === true || call.serverId !== serverId ||
        !restriction.includes(preapprovedToolDigest(call.toolName))
        ? "refused"
        : undefined;
  }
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
    if (decision?.answer === "unmanaged") return;
    if (decision?.answer === "denied") return "denied";
    return decision?.answer === "approved" && !decision.replayed ? undefined : "refused";
  };
}
