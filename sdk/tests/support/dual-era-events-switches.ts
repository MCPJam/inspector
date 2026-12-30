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
 * Each URL has its own events, subscriptions and timers. A key may appear
 * once; a second copy, an unknown key or an unknown value is refused with
 * HTTP 400, so a typo in a QA run cannot pass for the conformant server.
 */

/** Every switch and the values it takes. Each batch of rule checks adds its own. */
export const FIXTURE_SWITCHES = {
  off: ["events"],
  error: ["events/list"],
  eventsCaller: ["trusted"],
  eventsSchema: ["add-field", "add-field-terminate"],
  eventsStream: ["no-heartbeat", "comment-heartbeat"],
  eventsCursor: ["absent-replays", "absent-rejected"],
  eventsReplay: ["capped", "capped-silent", "none"],
} as const;

export type FixtureSwitchKey = keyof typeof FIXTURE_SWITCHES;

export type FixtureSwitches = {
  readonly [K in FixtureSwitchKey]?: (typeof FIXTURE_SWITCHES)[K][number];
};

export type ParsedFixtureSwitches =
  { switches: FixtureSwitches; key: string } | { error: string };

function isSwitchKey(key: string): key is FixtureSwitchKey {
  return Object.hasOwn(FIXTURE_SWITCHES, key);
}

/** The switches a request URL names, and the key of the state they select. */
export function parseFixtureSwitches(url: string): ParsedFixtureSwitches {
  const chosen = new Map<FixtureSwitchKey, string>();
  for (const [key, value] of new URL(url).searchParams) {
    if (!isSwitchKey(key)) return { error: `unknown switch "${key}"` };
    if (chosen.has(key)) return { error: `switch "${key}" is given twice` };
    const allowed: readonly string[] = FIXTURE_SWITCHES[key];
    if (!allowed.includes(value)) {
      return {
        error: `switch "${key}" takes ${allowed.join(" or ")}, not "${value}"`,
      };
    }
    chosen.set(key, value);
  }
  const sorted = [...chosen].sort(([a], [b]) => a.localeCompare(b));
  return {
    switches: Object.fromEntries(sorted),
    key: sorted.map(([key, value]) => `${key}=${value}`).join("&"),
  };
}
