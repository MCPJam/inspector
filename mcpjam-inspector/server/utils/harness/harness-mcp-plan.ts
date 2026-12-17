/**
 * The MCP route a harness turn takes, decided once after its servers connect.
 *
 * Pure: every input is a fact the runner already holds, so a new harness gets
 * its route from its adapter's declarations alone. The runner still provisions
 * whatever route this returns.
 *
 * Two fields describe a route. `upstream` is who talks to the user's server:
 * MCPJam's MCP client, or the harness's own client with its bytes forwarded.
 * `delivery` is how the harness gets the tools: in-process host tools, or an
 * MCP endpoint its native client dials. Whose handshake MCPJam's client used
 * is a fact of the connection the runner builds, so it is not decided here.
 */
import type {
  HarnessMcpAtTurnDelivery,
  HarnessMcpAtTurnForwardingKind,
  HarnessMcpAtTurnUpstream,
} from "@mcpjam/sdk/host-config/internal";
import type { HarnessDiscoveryRoute } from "@/shared/harness-model-support";
import type { AgentLoopDispatch } from "./agent-loop-dispatch";
import type { ForwardingRuntimeContract } from "./forwarding/runtime-contract";
import type { HarnessMcpProxyStrategy } from "./harness-proxy-strategy";

export const HARNESS_MCP_PLANNER_VERSION = "harness-mcp-plan-v1";

/** Why a turn did not forward, in the order the planner checks. */
export const HARNESS_MCP_PLAN_REASONS = [
  "forwarding flag off",
  "organization not enrolled",
  "runtime contract unqualified",
  "plane is not web-authorized",
  "scenario turn",
  "eval iteration",
  "journey run",
  "local execution target",
  "no host id",
  "no servers selected",
  "account routing",
  "MCP request limits",
  "forwarding not admitted; configured route retained",
] as const;
export type HarnessMcpPlanReason = (typeof HARNESS_MCP_PLAN_REASONS)[number];

export type HarnessForwardingAdmission = {
  delivery?: "native" | "bridge";
  gaps: string[];
};

export type HarnessMcpPlanFacts = {
  /** The MCP client the loop dispatch configured for this turn. */
  dispatch: Pick<AgentLoopDispatch, "mcpClient">;
  /** `qualifiedForwardingRuntime(adapter)`: absent once the pin moves. */
  forwardingRuntime: ForwardingRuntimeContract | undefined;
  forwardingOrganization: boolean;
  accountRouting: boolean;
  forwardingEnabled: boolean;
  plane: HarnessMcpProxyStrategy["plane"] | undefined;
  selectedServerCount: number;
  hostId?: string;
  scenarioId?: string;
  evalIterationId?: string;
  journeyRunId?: string;
  localExecution: boolean;
  /** A Swarm launch paces this turn's MCP traffic, which only MCPJam's client does. */
  mcpTrafficLimited?: boolean;
  /**
   * The adapter declares `mcpNativeDelivery: "web-connector"`: the vendor's
   * own app dials MCPJam's forwarding endpoint through a connector.
   */
  webConnector?: boolean;
  /** The capability check, run once and only for a forwarding candidate. */
  admit: () => HarnessForwardingAdmission;
};

export type HarnessMcpPlan = {
  upstream: HarnessMcpAtTurnUpstream;
  delivery: HarnessMcpAtTurnDelivery;
  forwardingKind?: HarnessMcpAtTurnForwardingKind;
  /** The hosted-chat forwarding surface is open for this turn. */
  surface: boolean;
  /** The turn was offered to the forwarding admission check. */
  candidate: boolean;
  gaps: string[];
  reasons: HarnessMcpPlanReason[];
};

export function configuredHarnessMcpDelivery(
  dispatch: Pick<AgentLoopDispatch, "mcpClient">,
): HarnessMcpPlan["delivery"] {
  return dispatch.mcpClient === "mcpjam" ? "host-tools" : "mcp-endpoint";
}

/** Hosted chat turns only: scenarios, evals, journeys and local runs never forward. */
export function hostedForwardingSurface(facts: {
  hostId?: string;
  scenarioId?: string;
  evalIterationId?: string;
  journeyRunId?: string;
  localExecution: boolean;
}): boolean {
  return (
    !!facts.hostId &&
    !facts.scenarioId &&
    !facts.evalIterationId &&
    !facts.journeyRunId &&
    !facts.localExecution
  );
}

/**
 * A web client's own route, on every surface. The exclusion list above exists
 * because a CLI runtime that is not forwarded still has MCPJam's proxy to fall
 * back to; a website has no such route, so its vendor's MCP client always
 * reaches the servers through the forwarding endpoint, which gates, records
 * and forwards each call. Admission is not asked: there is nothing to bridge.
 *
 * So none of the planner's reasons applies to it, the forwarding flag,
 * enrollment, the plane and an empty server list included: with no servers
 * there is simply nothing to forward. Its off switch is `web-clients-enabled`,
 * which the forwarding endpoint checks on every request to a connector, not
 * `HARNESS_NATIVE_FORWARDING`.
 */
const WEB_CONNECTOR_PLAN: HarnessMcpPlan = {
  upstream: "harness",
  delivery: "mcp-endpoint",
  forwardingKind: "pass-through",
  surface: true,
  candidate: true,
  gaps: [],
  reasons: [],
};

export function resolveHarnessMcpPlan(
  facts: HarnessMcpPlanFacts,
): HarnessMcpPlan {
  if (facts.webConnector) return { ...WEB_CONNECTOR_PLAN, gaps: [], reasons: [] };
  const configuredHarnessClient = facts.dispatch.mcpClient === "harness";
  const reasons: HarnessMcpPlanReason[] = [];
  const refuse = (blocked: boolean, reason: HarnessMcpPlanReason) => {
    if (blocked) reasons.push(reason);
  };
  refuse(!facts.forwardingEnabled, "forwarding flag off");
  refuse(!facts.forwardingOrganization, "organization not enrolled");
  refuse(facts.forwardingRuntime === undefined, "runtime contract unqualified");
  refuse(facts.plane !== "web-authorized", "plane is not web-authorized");
  refuse(!!facts.scenarioId, "scenario turn");
  refuse(!!facts.evalIterationId, "eval iteration");
  refuse(!!facts.journeyRunId, "journey run");
  refuse(facts.localExecution, "local execution target");
  refuse(!facts.hostId, "no host id");
  const surface = reasons.length === 0;
  refuse(facts.selectedServerCount === 0, "no servers selected");
  refuse(!configuredHarnessClient && facts.accountRouting, "account routing");
  refuse(!!facts.mcpTrafficLimited, "MCP request limits");
  const candidate = reasons.length === 0;
  // Decided once, before anything is dispatched: a turn never moves to
  // another route after a call has gone out.
  const admission: HarnessForwardingAdmission = candidate
    ? facts.admit()
    : { gaps: [] };
  const delivery = admission.delivery;
  refuse(
    candidate && delivery === undefined,
    "forwarding not admitted; configured route retained",
  );
  const forwardingKind: HarnessMcpAtTurnForwardingKind | undefined =
    delivery === "native"
      ? "pass-through"
      : delivery === "bridge"
        ? "profiled"
        : undefined;
  return {
    upstream: forwardingKind === "pass-through" ? "harness" : "mcpjam",
    delivery: forwardingKind !== undefined
      ? "mcp-endpoint"
      : configuredHarnessMcpDelivery(facts.dispatch),
    ...(forwardingKind !== undefined ? { forwardingKind } : {}),
    surface,
    candidate,
    gaps: admission.gaps,
    reasons,
  };
}

/** The label the discovery evidence table records routes under. */
export function toDiscoveryDeliveryLabel(
  plan: Pick<HarnessMcpPlan, "delivery" | "forwardingKind">,
): HarnessDiscoveryRoute["delivery"] {
  if (plan.forwardingKind === "profiled") return "forwarded-bridge";
  if (plan.forwardingKind === "pass-through") return "forwarded-native";
  return plan.delivery === "mcp-endpoint" ? "native-proxy" : "host-tools";
}

export function harnessDiscoveryRoute(
  plan: Pick<HarnessMcpPlan, "delivery" | "forwardingKind">,
  route: Omit<HarnessDiscoveryRoute, "delivery">,
): HarnessDiscoveryRoute {
  return { ...route, delivery: toDiscoveryDeliveryLabel(plan) };
}
