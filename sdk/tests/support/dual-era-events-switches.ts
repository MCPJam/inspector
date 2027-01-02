/**
 * The switches of the dual-era fixture's Events server. A switch is one query
 * parameter on the MCP URL, and it breaks exactly one thing, so every other
 * part of the server stays real:
 *
 *   /mcp                        the conformant server
 *   /mcp?off=events             Events not declared; `events/*` is not found
 *   /mcp?error=events/list      Events declared, `events/list` fails
 *   /mcp?eventsCaller=trusted   every caller is one signed-in test user
 *
 * Tool controls (all turn off background events):
 *
 *   ?eventsTool=manual          publish only when the tool is called
 *   ?eventsTool=missing         acknowledge the tool without publishing
 *   ?eventsTool=stall           hold the tool for 15 seconds or until cancelled
 *   ?eventsDelayMs=7000         acknowledge now, publish 7 seconds later
 *   ?eventsDuplicateMs=1000     repeat the same event 1 second after publishing
 *   ?webhook=ignore-challenge&eventsForbiddenDelayMs=500
 *                               delay only the unconfirmed delivery
 *
 * Streams and cursors:
 *
 *   ?eventsSchema=add-field             the event type gains an optional field
 *                                       half a second after a stream opens
 *   ?eventsSchema=add-field-terminate   the same, and the stream is terminated
 *   ?eventsStream=no-heartbeat          a quiet stream stays silent
 *   ?eventsStream=comment-heartbeat     a quiet stream gets only SSE comments
 *   ?eventsCursor=absent-replays        a poll with no `cursor` replays history
 *   ?eventsCursor=absent-rejected       a poll with no `cursor` gets -32602
 *   ?eventsReplay=capped                only the newest events are replayed, and
 *                                       `truncated` says so
 *   ?eventsReplay=capped-silent         the same, but a poll says
 *                                       `truncated: false` and a stream leaves
 *                                       `truncated` out
 *   ?eventsReplay=none                  no replay: every cursor sent is null
 *
 * The subscribe request. All but the first two need a signed-in caller, so
 * they go with `eventsCaller=trusted`:
 *
 *   ?eventsSubscribe=forbidden-32600      refuses an unknown caller with -32600
 *   ?eventsSubscribe=open-unsubscribe     looks up an unknown caller's
 *                                         `events/unsubscribe` as usual
 *   ?eventsSubscribe=any-secret           takes any `delivery.secret`
 *   ?eventsSubscribe=any-length-secret    takes `whsec_` secrets of any length
 *   ?eventsSubscribe=secret-32600         refuses a bad secret with -32600
 *   ?eventsSubscribe=null-grant           grants no expiry for a `ttlMs` number
 *   ?eventsSubscribe=null-default         grants no expiry when `ttlMs` is absent
 *   ?eventsSubscribe=http-url             takes an `http://` callback
 *   ?eventsSubscribe=http-url-32027       refuses an `http://` callback with -32027
 *   ?eventsSubscribe=no-permission-check  lets the caller use any workspace
 *   ?eventsSubscribe=long-grant           grants a day, whatever `ttlMs` says
 *   ?eventsSubscribe=short-grant          grants a minute at most
 *
 * Webhook deliveries, which all need `eventsCaller=trusted`:
 *
 *   ?webhook=retry-410            sends a delivery again after a 410
 *   ?webhook=drop-410             a 410 ends the subscription
 *   ?webhook=retry-413            sends a delivery again after a 413
 *   ?webhook=no-retry             never sends a delivery again
 *   ?webhook=retry-stale          a retry keeps the first attempt's timestamp,
 *                                 signature and body
 *   ?webhook=retry-old-signature  a retry has a new timestamp and the first
 *                                 attempt's signature
 *   ?webhook=error-other-word     `lastError` is a word the spec does not list
 *   ?webhook=error-raw-body       `lastError` is the endpoint's response body
 *   ?webhook=error-status-line    `lastError` is the endpoint's status line
 *   ?webhook=no-status            a refresh has no `deliveryStatus`
 *   ?webhook=follow-redirect      an event follows a redirect
 *   ?webhook=follow-challenge-redirect  the challenge follows a redirect
 *   ?webhook=ignore-challenge     a wrong answer to the challenge is taken
 *   ?webhook=no-challenge         sends no challenge
 *   ?webhook=no-signature         no POST has a `webhook-signature`
 *   ?webhook=id-from-event        the `webhook-id` is the `eventId`
 *   ?webhook=id-event-hash        the `webhook-id` is a hash of the `eventId`
 *   ?webhook=id-event-changed     the `webhook-id` is the `eventId` without its
 *                                 dashes, and the subscription's id
 *   ?webhook=no-subscription-id   no POST has an `X-MCP-Subscription-Id`
 *   ?webhook=wrong-subscription-id  that header names another subscription
 *   ?webhook=large-body           an event's body is larger than 256 KiB
 *
 * Each URL has its own events, subscriptions and timers. A key may appear
 * once; a second copy, an unknown key or an unknown value is refused with
 * HTTP 400, so a typo in a QA run cannot pass for the conformant server.
 */

/** Every switch and the values it takes. Each batch of rule checks adds its own. */
export const FIXTURE_SWITCHES = {
  off: ["events"],
  error: ["events/list"],
  eventsCaller: ["trusted"],
  eventsTool: ["manual", "missing", "stall"],
  eventsSchema: ["add-field", "add-field-terminate"],
  eventsStream: ["no-heartbeat", "comment-heartbeat"],
  eventsCursor: ["absent-replays", "absent-rejected"],
  eventsReplay: ["capped", "capped-silent", "none"],
  eventsSubscribe: [
    "forbidden-32600",
    "open-unsubscribe",
    "any-secret",
    "any-length-secret",
    "secret-32600",
    "null-grant",
    "null-default",
    "http-url",
    "http-url-32027",
    "no-permission-check",
    "long-grant",
    "short-grant",
  ],
  webhook: [
    "retry-410",
    "drop-410",
    "retry-413",
    "no-retry",
    "retry-stale",
    "retry-old-signature",
    "error-other-word",
    "error-raw-body",
    "error-status-line",
    "no-status",
    "follow-redirect",
    "follow-challenge-redirect",
    "ignore-challenge",
    "no-challenge",
    "no-signature",
    "id-from-event",
    "id-event-hash",
    "id-event-changed",
    "no-subscription-id",
    "wrong-subscription-id",
    "large-body",
  ],
} as const;

export const FIXTURE_TIMINGS = [
  "eventsDelayMs",
  "eventsDuplicateMs",
  "eventsForbiddenDelayMs",
] as const;

type Timing = (typeof FIXTURE_TIMINGS)[number];
export type FixtureSwitchKey = keyof typeof FIXTURE_SWITCHES;

export type FixtureSwitches = {
  readonly [K in FixtureSwitchKey]?: (typeof FIXTURE_SWITCHES)[K][number];
} & Partial<Record<Timing, number>>;

export type ParsedFixtureSwitches =
  { switches: FixtureSwitches; key: string } | { error: string };

function isSwitchKey(key: string): key is FixtureSwitchKey {
  return Object.hasOwn(FIXTURE_SWITCHES, key);
}

function isTiming(key: string): key is Timing {
  return FIXTURE_TIMINGS.some((timing) => timing === key);
}

/** The switches a request URL names, and the key of the state they select. */
export function parseFixtureSwitches(url: string): ParsedFixtureSwitches {
  const chosen = new Map<FixtureSwitchKey | Timing, string | number>();
  for (const [key, value] of new URL(url).searchParams) {
    if (!isSwitchKey(key) && !isTiming(key))
      return { error: `unknown switch "${key}"` };
    if (chosen.has(key)) return { error: `switch "${key}" is given twice` };
    if (isTiming(key)) {
      if (!/^[1-9]\d{0,5}$/.test(value) || Number(value) > 600_000) {
        return { error: `switch "${key}" takes 1 to 600000 milliseconds` };
      }
      chosen.set(key, Number(value));
      continue;
    }
    const allowed: readonly string[] = FIXTURE_SWITCHES[key];
    if (!allowed.includes(value)) {
      return {
        error: `switch "${key}" takes ${allowed.join(" or ")}, not "${value}"`,
      };
    }
    chosen.set(key, value);
  }
  if (
    chosen.has("eventsForbiddenDelayMs") &&
    chosen.get("webhook") !== "ignore-challenge"
  ) {
    return {
      error: "eventsForbiddenDelayMs requires webhook=ignore-challenge",
    };
  }
  if (
    ["missing", "stall"].includes(String(chosen.get("eventsTool"))) &&
    FIXTURE_TIMINGS.some((timing) => chosen.has(timing))
  ) {
    return {
      error: "A missing event or stalled tool cannot schedule a delivery",
    };
  }
  const sorted = [...chosen].sort(([a], [b]) => a.localeCompare(b));
  return {
    switches: Object.fromEntries(sorted),
    key: sorted.map(([key, value]) => `${key}=${value}`).join("&"),
  };
}
