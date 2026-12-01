import { z } from "zod";

import { getSystemLogger } from "../request-logger.js";
import {
  HARNESS_MCP_PLAN_REASONS,
  type HarnessMcpPlanReason,
} from "./harness-mcp-plan.js";

const planReason = z.custom<HarnessMcpPlanReason>(
  (value) =>
    typeof value === "string" &&
    HARNESS_MCP_PLAN_REASONS.includes(value as HarnessMcpPlanReason),
);

export type HarnessProxyConfigKind =
  | "session-envelope-v4"
  | "per-turn-v2"
  | "lane-bound-v3"
  | "session-envelope-v5-or-v6"
  | "sealed-v1"
  | "sealed-other"
  | "unsealed-token"
  | "no-token";

export function classifyHarnessProxyConfigKind(
  sealedProxyToken?: string,
  proxyToken?: string,
): HarnessProxyConfigKind {
  if (!sealedProxyToken) return proxyToken ? "unsealed-token" : "no-token";
  if (sealedProxyToken.startsWith("mcpjps2.")) return "per-turn-v2";
  if (sealedProxyToken.startsWith("mcpjps3.")) return "lane-bound-v3";
  if (sealedProxyToken.startsWith("mcpjps4.")) return "session-envelope-v4";
  if (
    sealedProxyToken.startsWith("mcpjps5.") ||
    sealedProxyToken.startsWith("mcpjps6.")
  ) {
    return "session-envelope-v5-or-v6";
  }
  return sealedProxyToken.startsWith("mcpjps1.") ? "sealed-v1" : "sealed-other";
}

const diagnosticSchema = z
  .object({
    event: z.enum([
      "route",
      "proxy_config",
      "grant_origin",
      "authorization",
      "refresh",
    ]),
    proxyMode: z.enum(["direct", "relay", "not-web-authorized"]).optional(),
    delivery: z.enum(["mcp-endpoint", "host-tools"]).optional(),
    forwardingKind: z.enum(["pass-through", "profiled", "none"]).optional(),
    planReasons: z.array(planReason).optional(),
    configKinds: z
      .array(
        z.enum([
          "session-envelope-v4",
          "per-turn-v2",
          "lane-bound-v3",
          "session-envelope-v5-or-v6",
          "sealed-v1",
          "sealed-other",
          "unsealed-token",
          "no-token",
        ]),
      )
      .optional(),
    sameOrigin: z.boolean().nullable().optional(),
    currentGrantValid: z.boolean().nullable().optional(),
    requestStage: z
      .enum([
        "session-auth",
        "proxy-token-auth",
        "proxy-turn-auth",
        "admission-passed",
        "turn-recheck",
        "upstream",
        "forwarding-refresh",
      ])
      .optional(),
    denialReason: z
      .enum([
        "none",
        "session-handle-invalid",
        "session-profile-missing",
        "session-grant-missing",
        "session-turn-denied",
        "session-authority-unavailable",
        "policy-mismatch",
        "proxy-claims-rejected",
        "proxy-turn-denied",
        "turn-authority-unavailable",
        "turn-advanced",
        "upstream-failure",
        "refresh-refused",
        "refresh-timeout",
        "refresh-connection-failed",
        "refresh-closed",
        "refresh-invalid-response",
        "refresh-cancelled",
        "refresh-not-requested",
        "refresh-invalid-state",
        "refresh-policy-mismatch",
        "refresh-endpoint-unavailable",
        "refresh-unavailable",
        "refresh-configuration-rejected",
        "refresh-reconnect-failed",
        "refresh-failed",
      ])
      .optional(),
    turnRelation: z.enum(["current", "previous", "unknown"]).optional(),
    refreshOutcome: z
      .enum([
        "not-requested",
        "started",
        "acknowledged",
        "refused",
        "timeout",
        "connection-failed",
        "closed",
        "invalid-response",
        "cancelled",
        "failed",
      ])
      .optional(),
  })
  .strict();

const authDiagnosticLogger = getSystemLogger("harness.auth");

export type HarnessAuthDiagnostic = z.infer<typeof diagnosticSchema>;

export function sanitizeHarnessAuthDiagnostic(
  input: unknown,
): HarnessAuthDiagnostic | undefined {
  const parsed = diagnosticSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function logHarnessAuthDiagnostic(input: unknown): void {
  const fields = sanitizeHarnessAuthDiagnostic(input);
  if (!fields) return;
  const {
    event: diagnosticEvent,
    configKinds,
    planReasons,
    sameOrigin,
    currentGrantValid,
    ...payload
  } = fields;
  const configs = configKinds?.length ? configKinds : [undefined];
  const reasons = planReasons?.length ? planReasons : [undefined];
  for (const configKind of configs) {
    for (const planReason of reasons) {
      authDiagnosticLogger.event("harness.auth.diagnostic", {
        diagnosticEvent,
        ...payload,
        ...(configKind ? { configKind } : {}),
        ...(planReason ? { planReason } : {}),
        ...(sameOrigin == null ? {} : { sameOrigin }),
        ...(currentGrantValid == null ? {} : { currentGrantValid }),
      });
    }
  }
}
