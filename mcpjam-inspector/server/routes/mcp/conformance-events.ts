import { Hono } from "hono";
import { z } from "zod";
import {
  eventsConformanceBodySchema,
  normalizeEventsProfile,
  pushOnlyRuleChecks,
  resolveSelectedCheckIds,
  requiresInbox,
  runsRuleChecks,
  type EventsConformanceBody,
} from "../shared/conformance-events.js";
import { CONFORMANCE_EVENTS_PUSH_FLAG } from "../../../shared/client-feature-flags.js";
import { resolveConformanceEventsRollout } from "../../utils/conformance-events-rollout.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  runEventsConformance,
  type EventsConformanceReceiverPort,
  type EventsConformanceResult,
  type EventsConformanceTargets,
  type MCPClientManager,
} from "@mcpjam/sdk";
import { withLocalEventsVersion } from "./events-version.js";
import { logger } from "../../utils/logger.js";
import { openLocalConformanceReceiver } from "../../services/events/local-conformance-receiver.js";
import {
  localEventsCallbackBase,
  resolveWebhookReceiver,
} from "../../services/events/receivers.js";

class InvalidEventsReceiverError extends Error {}

interface ExecuteLocalEventsConformanceArgs {
  manager: MCPClientManager;
  serverId: string;
  body: EventsConformanceBody;
  /** `conformance-events-push` for this request. Off unless the route says so. */
  pushChecks?: boolean;
  signal?: AbortSignal;
}

export async function executeLocalEventsConformance(
  args: ExecuteLocalEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const { publicOrigin, insecureLocalReceiver } = args.body;
  const pushChecks = args.pushChecks === true;
  const resolvedCheckIds = resolveSelectedCheckIds(args.body, pushChecks);
  let receiver: EventsConformanceReceiverPort | undefined;
  if (
    (publicOrigin || insecureLocalReceiver) &&
    requiresInbox(args.body, resolvedCheckIds)
  ) {
    const resolved = resolveWebhookReceiver(
      publicOrigin
        ? { kind: "custom", baseUrl: publicOrigin }
        : { kind: "local" },
      localEventsCallbackBase(),
      args.serverId,
    );
    if ("reason" in resolved)
      throw new InvalidEventsReceiverError(resolved.reason);
    if (resolved.receiver.insecure && !insecureLocalReceiver) {
      throw new InvalidEventsReceiverError(
        "Allow plain HTTP for this run or use an HTTPS callback.",
      );
    }
    receiver = openLocalConformanceReceiver(
      args.manager,
      args.serverId,
      resolved.receiver.callbackBase,
    );
  }
  try {
    const run = (manager: MCPClientManager, serverId: string) =>
      runEventsConformance({
        __suppressTelemetry: true,
        manager,
        serverId,
        profile: normalizeEventsProfile(args.body.profile),
        ruleChecks: runsRuleChecks(resolvedCheckIds),
        pushChecks,
        ...(receiver ? { receiver } : {}),
        ...(args.body.checkInputs
          ? { checkInputs: args.body.checkInputs }
          : {}),
        ...(args.body.targets
          ? { targets: args.body.targets as EventsConformanceTargets }
          : {}),
        ...(args.body.eventArguments
          ? { eventArguments: args.body.eventArguments }
          : {}),
        ...(resolvedCheckIds ? { checkIds: resolvedCheckIds } : {}),
        ...(args.body.waitForEventMs !== undefined
          ? { waitForEventMs: args.body.waitForEventMs }
          : {}),
        ...(args.body.pushHeartbeatWaitMs !== undefined
          ? { pushHeartbeatWaitMs: args.body.pushHeartbeatWaitMs }
          : {}),
        ...(args.body.cleanupTimeoutMs !== undefined
          ? { cleanupTimeoutMs: args.body.cleanupTimeoutMs }
          : {}),
        ...(args.signal ? { signal: args.signal } : {}),
      });
    return await withLocalEventsVersion(
      args.manager, args.serverId, args.body.protocolVersion, run, args.signal,
    );
  } finally {
    if (receiver) {
      await receiver.close().catch((error) => {
        logger.warn("[conformance.events] local receiver cleanup failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }
}

const localEventsSchema = eventsConformanceBodySchema.safeExtend({
  serverId: z.string().min(1),
});

const eventsConformanceLocal = new Hono();

eventsConformanceLocal.post("/", async (c) => {
  try {
    const enabled = await resolveConformanceEventsRollout(
      c.req.header("authorization"),
    );
    if (!enabled) {
      return c.json(
        {
          success: false,
          error:
            "Events conformance is not enabled. Turn on the conformance-events-enabled feature flag to run it in Inspector.",
        },
        403,
      );
    }
    const body = await c.req.json();
    const parsed = localEventsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }
    const pushChecks = await resolveConformanceEventsRollout(
      c.req.header("authorization"),
      CONFORMANCE_EVENTS_PUSH_FLAG,
    );
    if (!pushChecks && pushOnlyRuleChecks(parsed.data.checkIds).length > 0) {
      return c.json(
        {
          success: false,
          error:
            "Push-only Events checks are not enabled. Turn on the conformance-events-push feature flag to run them in Inspector.",
        },
        403,
      );
    }
    const result = await executeLocalEventsConformance({
      manager: c.mcpClientManager,
      serverId: parsed.data.serverId,
      body: parsed.data,
      pushChecks,
      signal: c.req.raw.signal,
    });
    return c.json({ success: true, result });
  } catch (error) {
    if (error instanceof InvalidEventsReceiverError) {
      return c.json({ success: false, error: error.message }, 400);
    }
    reportRouteFailure("[Conformance Events]", error, {
      source: "mcp.conformance.events",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

export default eventsConformanceLocal;
