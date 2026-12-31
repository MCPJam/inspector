/**
 * The two ways a rule check talks to the server: one request with exactly the
 * params it names, and one open `events/stream` whose messages it reads.
 */
import {
  isJSONRPCErrorResponse,
  SdkHttpError,
} from "@modelcontextprotocol/client";
import { isAuthorizationRefusal } from "../../conformance-authorization.js";
import { needsSetupDetails } from "../../conformance-input.js";
import {
  credentialsFromServerConfig,
  loginRequiredDetails,
  sentCredentials,
} from "../../conformance-login.js";
import { isUnauthorized401 } from "../../mcp-client-manager/errors.js";
import type {
  HttpServerConfig,
  MCPClientManager,
} from "../../mcp-client-manager/index.js";
import {
  EventsActiveNotificationMethod,
  EventsErrorNotificationMethod,
  EventsEventNotificationMethod,
  EventsHeartbeatNotificationMethod,
  EventsStreamMethod,
  EventsTerminatedNotificationMethod,
  type EventsRequestMethod,
} from "../../mcp-client-manager/events-ext.js";
import { EVENTS_SUBSCRIPTION_ID_META_KEY } from "../../mcp-client-manager/events-ext-schemas.js";
import { normalizeHeaders } from "../../mcp-client-manager/transport-utils.js";
import { sleepWithSignal } from "../delivery-watchers.js";
import { isRecord, requiredArguments } from "./reading.js";
import {
  RuleCouldNotRun,
  type RuleContext,
  type RuleEventType,
  type RuleRefusal,
  type RuleReply,
  type RuleStream,
  type RuleStreamEnd,
  type RuleStreamMessage,
  type RuleTarget,
} from "./types.js";
import { FORBIDDEN, INVALID_PARAMS } from "./webhook-probe.js";

const STREAM_METHODS = [
  EventsActiveNotificationMethod,
  EventsEventNotificationMethod,
  EventsHeartbeatNotificationMethod,
  EventsErrorNotificationMethod,
  EventsTerminatedNotificationMethod,
] as const;

/** A stream a check forgot to close ends by itself after this long. */
const STREAM_MAX_MS = 10 * 60_000;
const FINAL_FRAME_GRACE_MS = 50;

/** A server may send its JSON-RPC error with an HTTP error status. */
function httpReply(error: unknown): (RuleReply & { ok: false }) | undefined {
  if (!(error instanceof SdkHttpError)) return undefined;
  const { text } = error.data;
  if (typeof text !== "string" || !text.trimStart().startsWith("{"))
    return undefined;
  try {
    const reply: unknown = JSON.parse(text);
    return isJSONRPCErrorResponse(reply)
      ? { ok: false, ...reply.error }
      : undefined;
  } catch {
    // Not JSON after all: a gateway's page, reported as an answer with no code.
    return undefined;
  }
}

/** The JSON-RPC error inside whatever the client threw, when there is one. */
function rpcReply(error: unknown): RuleReply & { ok: false } {
  const overHttp = httpReply(error);
  if (overHttp) return overHttp;
  const direct = isRecord(error) ? error : {};
  const nested = isRecord(direct.error) ? direct.error : {};
  const source = typeof direct.code === "number" ? direct : nested;
  const message = error instanceof Error ? error.message : String(error);
  return typeof source.code === "number"
    ? {
        ok: false,
        code: source.code,
        message: typeof source.message === "string" ? source.message : message,
        ...(source.data !== undefined ? { data: source.data } : {}),
      }
    : { ok: false, code: null, message };
}

/** What the client threw, as the reply a check reads. */
function failedReply(error: unknown): RuleReply & { ok: false } {
  const reply = rpcReply(error);
  return isAuthorizationRefusal(error) || isUnauthorized401(error)
    ? { ...reply, unauthorized: true }
    : reply;
}

/**
 * The `details` of a check that `refusals` stopped, when what the server wants
 * is a login. An HTTP 401 always says so. `Forbidden` says so only to a run
 * with no login: "Servers MUST reject calls without an authorized principal
 * with `Forbidden`" (events.mdx:477). With one, it is about permissions.
 */
export function loginGap(
  manager: MCPClientManager,
  serverId: string,
  refusals: readonly RuleRefusal[]
): Record<string, unknown> | undefined {
  const config = manager.getServerConfig(serverId);
  const source = credentialsFromServerConfig(config);
  // As in `withoutLogin`, any custom header may be a login.
  const noLogin =
    config?.url !== undefined &&
    config.credentialSource === undefined &&
    !sentCredentials(source) &&
    Object.keys(normalizeHeaders(config.requestInit?.headers)).length === 0;
  return refusals.some(
    ({ code, unauthorized }) => unauthorized || (noLogin && code === FORBIDDEN)
  )
    ? loginRequiredDetails(undefined, source)
    : undefined;
}

/**
 * The `details` of a check that got no subscription because the run's own
 * webhook URL is `http://`: "Servers MUST reject `events/subscribe` with a
 * non-`https` `delivery.url` (`InvalidParams`)" (events.mdx:622). A refusal
 * with another code is not that one. When the check could read a second
 * delivery mode, that one decides, as in a run with no receiver.
 */
export function receiverGap(
  { receiver, modes }: Pick<RuleContext, "receiver" | "modes">,
  subscribes: readonly RuleReply[]
): Record<string, unknown> | undefined {
  const refused =
    subscribes.some((reply) => !reply.ok && reply.code === INVALID_PARAMS) &&
    !subscribes.some((reply) => reply.ok);
  return refused &&
    receiver?.insecure &&
    modes.every((mode) => mode === "webhook")
    ? needsSetupDetails("eventsWebhookReceiver")
    : undefined;
}

/**
 * The `details` of a check whose request was refused as `InvalidParams` while
 * it left out a field the event's `inputSchema` requires. Only the caller can
 * know the value, so the message names the fields. With every required field
 * sent, the refusal is not about a missing one and stays the server's.
 */
export function argumentsGap(
  type: RuleEventType,
  target: RuleTarget,
  refusals: readonly RuleRefusal[]
): Record<string, unknown> | undefined {
  const missing = requiredArguments(type).filter(
    (field) => target.arguments[field] === undefined
  );
  if (
    missing.length === 0 ||
    !refusals.some(({ code }) => code === INVALID_PARAMS)
  )
    return undefined;
  const last = missing[missing.length - 1];
  const fields =
    missing.length === 1 ? last : `${missing.slice(0, -1).join(", ")} and ${last}`;
  return needsSetupDetails(
    "eventsEvent",
    `The event ${type.name} needs ${fields}. Add ${missing.length === 1 ? "it" : "them"} in setup, then run again.`
  );
}

/** Every field of a connection's config that can carry or renew a login. */
const NO_LOGIN = {
  accessToken: undefined,
  authProvider: undefined,
  refreshToken: undefined,
  clientId: undefined,
  clientSecret: undefined,
  onTokensRotated: undefined,
  onUnauthorized: undefined,
  sessionId: undefined,
} satisfies Partial<HttpServerConfig>;

/**
 * Open a second connection to the server with every login left out, custom
 * headers included, since any of them may be one. The URL stays as it is. It
 * goes through the run's own manager, so that a hosted run keeps its rules on
 * which addresses it may reach.
 */
export async function withoutLogin<T>(
  manager: MCPClientManager,
  serverId: string,
  signal: AbortSignal,
  use: (request: RuleContext["request"]) => Promise<T>
): Promise<T> {
  const config = manager.getServerConfig(serverId);
  if (!config?.url) {
    throw new RuleCouldNotRun("only an HTTP connection can have a login");
  }
  const anonymousId = `${serverId} (no login)`;
  try {
    try {
      await manager.connectToServer(
        anonymousId,
        {
          ...config,
          ...NO_LOGIN,
          requestInit: { ...config.requestInit, headers: undefined },
        },
        { signal }
      );
    } catch (error) {
      const { message } = failedReply(error);
      throw new RuleCouldNotRun(
        `the server does not let a caller with no login connect: ${message}`
      );
    }
    const support = await manager.ensureEventsSupport(anonymousId);
    if (support.beta !== true) {
      throw new RuleCouldNotRun(
        "the server does not declare Events to a caller with no login"
      );
    }
    return await use((method, params) =>
      requestRule(manager, anonymousId, method, params, signal)
    );
  } finally {
    await manager.removeServer(anonymousId);
  }
}

export async function requestRule(
  manager: MCPClientManager,
  serverId: string,
  method: EventsRequestMethod,
  params: Record<string, unknown>,
  signal: AbortSignal
): Promise<RuleReply> {
  try {
    return {
      ok: true,
      result: await manager.probeServerEvents(serverId, method, params, {
        signal,
      }),
    };
  } catch (error) {
    return failedReply(error);
  }
}

export function openRuleStream(
  manager: MCPClientManager,
  serverId: string,
  params: Record<string, unknown>,
  signal: AbortSignal
): RuleStream {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  const seen: Array<{ subscription: unknown; message: RuleStreamMessage }> = [];
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const waiter of [...waiters]) waiter();
  };
  let requestId: string | number | undefined;
  let end: RuleStreamEnd | undefined;

  const handlers = STREAM_METHODS.map((method) => {
    const handler = (notification: { params?: Record<string, unknown> }) => {
      const params = notification.params ?? {};
      const meta = isRecord(params._meta) ? params._meta : {};
      seen.push({
        subscription: meta[EVENTS_SUBSCRIPTION_ID_META_KEY],
        message: { method, params, at: Date.now() },
      });
      wake();
    };
    manager.addNotificationHandler(serverId, method, handler);
    return { method, handler };
  });

  const messages = () =>
    requestId === undefined
      ? []
      : seen
          .filter((entry) => entry.subscription === requestId)
          .map((entry) => entry.message);

  const request = manager
    .probeServerEvents(serverId, EventsStreamMethod, params, {
      signal: controller.signal,
      timeout: STREAM_MAX_MS,
      stream: {
        onRequestId: (id) => {
          requestId = id;
          wake();
        },
        // A final answer settles the request first. With none it never would.
        onRequestStreamEnd: () => {
          setTimeout(onAbort, FINAL_FRAME_GRACE_MS);
        },
      },
    })
    .then(
      (result): RuleStreamEnd => ({ kind: "result", result }),
      (error): RuleStreamEnd => {
        if (controller.signal.aborted) return { kind: "closed" };
        const { code, message, unauthorized } = failedReply(error);
        return {
          kind: "error",
          code,
          message,
          ...(unauthorized ? { unauthorized } : {}),
        };
      }
    )
    .then((outcome) => {
      end = outcome;
      wake();
      return outcome;
    });

  /** Until something arrives, the stream ends, `ms` pass or the run is cancelled. */
  const nextWake = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });

  /** Poll `read` on each wake, until it answers or nothing more can come. */
  const until = async <T>(
    read: () => T | undefined,
    timeoutMs: number
  ): Promise<T | undefined> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = read();
      if (value !== undefined) return value;
      const left = deadline - Date.now();
      if (left <= 0 || signal.aborted) return undefined;
      if (end) {
        // The last notifications can be handled just after the final frame.
        await sleepWithSignal(Math.min(left, FINAL_FRAME_GRACE_MS), signal);
        return read();
      }
      await nextWake(left);
    }
  };

  return {
    openedAt: Date.now(),
    get messages() {
      return messages();
    },
    get end() {
      return end;
    },
    waitFor: (matches, timeoutMs, from = 0) =>
      until(() => messages().slice(from).find(matches), timeoutMs),
    waitForEnd: (timeoutMs) => until(() => end, timeoutMs),
    async close() {
      controller.abort();
      await request;
      signal.removeEventListener("abort", onAbort);
      for (const { method, handler } of handlers) {
        manager.removeNotificationHandler(serverId, method, handler);
      }
    },
  };
}
