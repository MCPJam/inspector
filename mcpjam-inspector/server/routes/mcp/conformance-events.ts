import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  eventsConformanceBodySchema,
  eventsRunContext,
  normalizeEventsProfile,
  PUSH_AND_SHOULDS_OFF_MESSAGE,
  pushOrShouldChecks,
  resolveSelectedCheckIds,
  requiresInbox,
  runsRuleChecks,
  runEventsWithinDeadline,
  type EventsProgress,
  type EventsRunOptions,
} from "../shared/conformance-events.js";
import { CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG } from "../../../shared/client-feature-flags.js";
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
import { requestBearer } from "../../utils/latest-local-bearer.js";
import { logger } from "../../utils/logger.js";
import { createHostedEventsConformanceReceiver } from "../../services/events/conformance-receiver.js";
import { relayInboxEndpoint } from "../../services/events/hosted-relay.js";
import { randomInboxId } from "../../services/events/inbox-id.js";
import { openLocalConformanceReceiver } from "../../services/events/local-conformance-receiver.js";
import {
  localEventsCallbackBase,
  resolveWebhookReceiver,
} from "../../services/events/receivers.js";

class InvalidEventsReceiverError extends Error {}

interface ExecuteLocalEventsConformanceArgs extends EventsRunOptions {
  manager: MCPClientManager;
  serverId: string;
  /** Receive webhooks at an MCPJam URL, made with this person's login. */
  hostedReceiver?: { projectId: string; bearer: string };
}

export async function executeLocalEventsConformance(
  args: ExecuteLocalEventsConformanceArgs,
): Promise<EventsConformanceResult> {
  const start = Date.now();
  const { publicOrigin, insecureLocalReceiver } = args.body;
  const pushAndShoulds = args.pushAndShoulds === true;
  const resolvedCheckIds = resolveSelectedCheckIds(args.body, pushAndShoulds);
  let receiver: EventsConformanceReceiverPort | undefined;
  if (args.hostedReceiver && requiresInbox(args.body, resolvedCheckIds)) {
    receiver = createHostedEventsConformanceReceiver({
      endpoint: relayInboxEndpoint({
        scope: "run",
        sessionId: randomInboxId(),
        ...args.hostedReceiver,
      }),
    });
  } else if (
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
    const run = (manager: MCPClientManager, serverId: string) => {
      return runEventsConformance({
        __suppressTelemetry: true,
        manager,
        serverId,
        profile: normalizeEventsProfile(args.body.profile),
        ruleChecks: runsRuleChecks(resolvedCheckIds),
        pushAndShoulds,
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
        ...eventsRunContext(args, start),
        ...(args.body.pushHeartbeatWaitMs !== undefined
          ? { pushHeartbeatWaitMs: args.body.pushHeartbeatWaitMs }
          : {}),
        ...(args.body.cleanupTimeoutMs !== undefined
          ? { cleanupTimeoutMs: args.body.cleanupTimeoutMs }
          : {}),
      });
    };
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
  /** Use an MCPJam URL, made in this project. Replaces `publicOrigin`. */
  hostedReceiver: z.object({ projectId: z.string().min(1) }).optional(),
});

const eventsConformanceLocal = new Hono();

eventsConformanceLocal.post("/", async (c) => {
  const requestStartedAt = Date.now();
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
    const { serverId, hostedReceiver } = parsed.data;
    const bearer = requestBearer(c);
    if (hostedReceiver && !bearer) {
      throw new InvalidEventsReceiverError("Sign in to MCPJam to use an MCPJam URL.");
    }
    const pushAndShoulds = await resolveConformanceEventsRollout(
      c.req.header("authorization"),
      CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
    );
    if (
      !pushAndShoulds &&
      pushOrShouldChecks(parsed.data.checkIds).length > 0
    ) {
      return c.json(
        { success: false, error: PUSH_AND_SHOULDS_OFF_MESSAGE },
        403,
      );
    }
    const run = (
      signal: AbortSignal,
      progress?: EventsProgress,
    ) => runEventsWithinDeadline(
      { body: parsed.data, signal, pushAndShoulds, ...progress },
      serverId,
      requestStartedAt,
      (options) => executeLocalEventsConformance({
        ...options,
        manager: c.mcpClientManager,
        serverId,
        ...(hostedReceiver && bearer
          ? { hostedReceiver: { ...hostedReceiver, bearer } }
          : {}),
      }),
    );
    // The browser owns the whole run. Send completed checks before it aborts
    // this request so it can still save them when a later check times out.
    if (c.req.header("accept") === "text/event-stream") {
      return streamSSE(c, async (stream) => {
        const cancel = new AbortController();
        stream.onAbort(() => cancel.abort());
        const signal = AbortSignal.any([c.req.raw.signal, cancel.signal]);
        // A replay can fire 1,000 triggers. Send each state change just once.
        const sentStatuses = new Map<string, string>();
        try {
          const result = await run(signal, {
            onCheckStart: (started) => {
              void stream.writeSSE({ data: JSON.stringify({ started }) });
            },
            onTriggerUpdate: (journal) => {
              const triggers = journal.filter(({ groupId, status }) => {
                if (sentStatuses.get(groupId) === status) return false;
                sentStatuses.set(groupId, status);
                return true;
              });
              if (triggers.length) void stream.writeSSE({ data: JSON.stringify({ triggers }) });
            },
            onCheckComplete: (partial) =>
              stream.writeSSE({ data: JSON.stringify({ partial }) }),
          });
          await stream.writeSSE({ data: JSON.stringify({ result }) });
        } catch (error) {
          if (signal.aborted) return;
          if (!(error instanceof InvalidEventsReceiverError)) reportFailure(error);
          await stream.writeSSE({
            data: JSON.stringify({
              error: error instanceof Error ? error.message : "Unknown error",
            }),
          });
        }
      });
    }
    const result = await run(c.req.raw.signal);
    return c.json({ success: true, result });
  } catch (error) {
    if (error instanceof InvalidEventsReceiverError) {
      return c.json({ success: false, error: error.message }, 400);
    }
    reportFailure(error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

function reportFailure(error: unknown) {
  reportRouteFailure("[Conformance Events]", error, {
    source: "mcp.conformance.events",
    hop: "user_server_hop",
  });
}

export default eventsConformanceLocal;
