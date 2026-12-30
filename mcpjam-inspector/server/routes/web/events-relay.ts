/**
 * MCPJam webhook URLs for the LOCAL app (`/api/web/events-relay/*`, bearer
 * auth).
 *
 * The inbox Worker's admin API creates receiver slots, and its admin token can
 * never ship to a laptop. The local app sends its slot calls here with the
 * signed-in person's login, and this server makes them with the token.
 *
 *   POST feed/:projectId/:sessionId/viewer-token → EventsViewerTokenResponse
 *   POST {feed|run}/:projectId/:sessionId/slots
 *   POST|GET {feed|run}/:projectId/:sessionId/slots/:slotId/:action
 *
 * `feed` serves subscriptions in the Events tab and Playground, `run` one
 * conformance run. `sessionId` is a random id the local app picks, so two
 * laptops never share an inbox.
 *
 * The Worker checks neither owners nor amounts, so this router does:
 *   - the caller must have Events access to the project;
 *   - the inbox id is derived from the verified user (`relayInboxId`), so a
 *     slot id from someone else's inbox does not exist in the caller's;
 *   - a slot never dispatches, so a delivery can't start a saved automation;
 *   - only the actions below exist: `append`, `dispatch` and `viewer-epoch`
 *     stay hosted-only.
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  ErrorCode,
  parseWithSchema,
  readJsonBody,
  WebRouteError,
} from "./errors.js";
import {
  feedAccess,
  requireEventsAccess,
  requireViewerKey,
  viewerUserId,
} from "./events.js";
import { createFixedWindowMap } from "../../middleware/passthrough-rate-limit.js";
import {
  adminInboxEndpoint,
  type InboxEndpoint,
} from "../../services/events/inbox-endpoint.js";
import {
  isInboxId,
  relayInboxId,
  type RelayScope,
} from "../../services/events/inbox-id.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

/** A slot not bound to a server subscription by then answers 410. */
const MAX_PENDING_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** The Worker closes a conformance stream after 60 s. */
const STREAM_TIMEOUT_MS = 65_000;

/**
 * New slots one person may ask for, per replica like every limit here. A full
 * conformance run takes 22, so this allows about 27 runs.
 */
export const RELAY_SLOT_LIMIT = 600;
const RELAY_SLOT_WINDOW_MS = 10 * 60_000;
const slotWindows = createFixedWindowMap(RELAY_SLOT_LIMIT, RELAY_SLOT_WINDOW_MS);

const noBody = z.object({});
const reconcileBody = z.object({ serverSubscriptionId: z.string().min(1) });

const POST_ACTIONS: Record<RelayScope, Map<string, z.ZodType>> = {
  feed: new Map<string, z.ZodType>([
    ["secret", noBody],
    ["reconcile", reconcileBody],
    ["unbind", z.object({ replace: z.literal(true).optional() })],
    ["rotate", z.object({ overlapMs: z.number().int().min(0).optional() })],
    ["retire-previous", noBody],
    ["remove", noBody],
  ]),
  run: new Map<string, z.ZodType>([
    ["reconcile", reconcileBody],
    ["remove", noBody],
    [
      "conformance-probe",
      z.object({
        refuseChallenge: z.boolean().optional(),
        redirect: z.boolean().optional(),
      }),
    ],
  ]),
};

const GET_ACTIONS: Record<RelayScope, ReadonlySet<string>> = {
  feed: new Set(["state"]),
  run: new Set(["conformance-observations", "conformance-stream"]),
};

const findSlotSchema = z.object({
  recoverOnly: z.literal(true),
  idempotencyKey: z.string().min(1),
});
const newSlotSchema = z.object({
  logicalSubscriptionId: z.string().min(1),
  bindingKey: z.string().min(1),
  idempotencyKey: z.string().min(1),
  pendingTtlMs: z.number().int().positive().optional(),
});
const slotSchema = z.union([findSlotSchema, newSlotSchema]);

interface Caller {
  scope: RelayScope;
  projectId: string;
  userId: string;
  inboxId: string;
  inbox: InboxEndpoint;
}

function notFound(): WebRouteError {
  return new WebRouteError(404, ErrorCode.EVENTS_NOT_FOUND, "Not found");
}

/** Who is calling and which inbox is theirs, or a refusal. */
async function requireCaller(c: Context): Promise<Caller> {
  const { scope, projectId, sessionId } = c.req.param() as Record<
    string,
    string
  >;
  if ((scope !== "feed" && scope !== "run") || !isInboxId(sessionId)) {
    throw notFound();
  }
  const key = requireViewerKey();
  await requireEventsAccess(c, projectId);
  const userId = await viewerUserId(c);
  const inboxId = relayInboxId({ scope, userId, projectId, sessionId }, key);
  return {
    scope,
    projectId,
    userId,
    inboxId,
    inbox: adminInboxEndpoint({ inboxId }),
  };
}

function inboxUnavailable(cause: unknown): WebRouteError {
  reportRouteFailure("[web.events-relay] inbox call failed", cause, {
    source: "web.events-relay",
    hop: "mcpjam_internal",
  });
  return new WebRouteError(
    502,
    ErrorCode.EVENTS_UNAVAILABLE,
    "The MCPJam webhook inbox did not answer.",
  );
}

/** Make one admin call and hand its answer back unread: it can hold a secret. */
async function callInbox(
  c: Context,
  inbox: InboxEndpoint,
  path: string,
  options: { body?: unknown; timeoutMs?: number } = {},
): Promise<Response> {
  const credential = await inbox.headers();
  if (!credential) {
    throw new WebRouteError(
      503,
      ErrorCode.EVENTS_UNAVAILABLE,
      "MCP Events are not configured on this deployment.",
    );
  }
  const post = options.body !== undefined;
  let answer: Response;
  try {
    answer = await fetch(`${inbox.url}${path}`, {
      method: post ? "POST" : "GET",
      headers: {
        ...credential,
        ...(post ? { "content-type": "application/json" } : {}),
      },
      ...(post ? { body: JSON.stringify(options.body) } : {}),
      // A redirect would carry the admin token to an origin we did not pick.
      redirect: "manual",
      signal: AbortSignal.any([
        c.req.raw.signal,
        AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      ]),
    });
  } catch (error) {
    throw inboxUnavailable(error);
  }
  // Our own credential or address is wrong. Passed on, a 401 would tell the
  // local app that the PERSON has to sign in again.
  if ([401, 403].includes(answer.status) || (answer.status >= 300 && answer.status < 400)) {
    await answer.body?.cancel();
    throw inboxUnavailable(
      new Error(`The inbox admin API answered ${answer.status}`),
    );
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  for (const name of ["content-type", "retry-after"]) {
    const value = answer.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(answer.body, { status: answer.status, headers });
}

const relay = new Hono();

relay.post("/:scope/:projectId/:sessionId/viewer-token", async (c) => {
  const { scope, projectId, userId, inboxId } = await requireCaller(c);
  if (scope !== "feed") throw notFound();
  c.header("Cache-Control", "no-store");
  return c.json(
    // The whole inbox is this person's own.
    await feedAccess({ inboxId, projectId, userId, access: { scope: "project" } }),
  );
});

relay.post("/:scope/:projectId/:sessionId/slots", async (c) => {
  const caller = await requireCaller(c);
  const body = parseWithSchema(slotSchema, await readJsonBody(c));
  if ("recoverOnly" in body) {
    return callInbox(c, caller.inbox, "/slots", { body });
  }
  const waitMs = slotWindows.charge(caller.userId);
  if (waitMs !== null) {
    throw new WebRouteError(
      429,
      ErrorCode.RATE_LIMITED,
      "Too many new webhook URLs. Try again in a few minutes.",
    ).withHeaders({
      "Retry-After": String(Math.max(1, Math.ceil(waitMs / 1000))),
    });
  }
  return callInbox(c, caller.inbox, "/slots", {
    body: {
      logicalSubscriptionId: body.logicalSubscriptionId,
      bindingKey: body.bindingKey,
      idempotencyKey: body.idempotencyKey,
      projectId: caller.projectId,
      environmentId: null,
      dispatch: false,
      pendingTtlMs: Math.min(
        body.pendingTtlMs ?? MAX_PENDING_TTL_MS,
        MAX_PENDING_TTL_MS,
      ),
      ...(caller.scope === "run" ? { conformance: true } : {}),
    },
  });
});

relay.post("/:scope/:projectId/:sessionId/slots/:slotId/:action", async (c) => {
  const caller = await requireCaller(c);
  const { slotId, action } = c.req.param();
  const schema = POST_ACTIONS[caller.scope].get(action);
  if (!schema || !isInboxId(slotId)) throw notFound();
  return callInbox(c, caller.inbox, `/slots/${slotId}/${action}`, {
    body: parseWithSchema(schema, await readJsonBody(c)),
  });
});

relay.get("/:scope/:projectId/:sessionId/slots/:slotId/:action", async (c) => {
  const caller = await requireCaller(c);
  const { slotId, action } = c.req.param();
  if (!GET_ACTIONS[caller.scope].has(action) || !isInboxId(slotId)) {
    throw notFound();
  }
  const streaming = action === "conformance-stream";
  const after = Number(c.req.query("after") ?? 0);
  if (!Number.isSafeInteger(after) || after < 0) throw notFound();
  return callInbox(
    c,
    caller.inbox,
    `/slots/${slotId}/${action}${streaming ? `?after=${after}` : ""}`,
    streaming ? { timeoutMs: STREAM_TIMEOUT_MS } : {},
  );
});

/** Test-only: forget who asked for how many slots. */
export function resetRelaySlotLimitForTests(): void {
  slotWindows.clear();
}

export default relay;
