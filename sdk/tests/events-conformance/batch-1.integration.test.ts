/**
 * Batch 1, "streams and cursors": every row of the rubric for events-1 to
 * events-5, run the way the CLI runs it against the row's switch URL.
 */
import { describe, expect, it } from "vitest";
import {
  EVENTS_RULE_CHECKS,
  type EventsRuleCheckId,
} from "../../src/events-conformance/rule-checks.js";
import { events5 } from "../../src/events-conformance/rules/events-5.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import { recordingFetch, type WireRequest } from "../client-rules/harness.js";
import { methodOf } from "../support/events-raw-requests.js";
import {
  answering,
  deliverToReceiver,
  rubricStatus,
  runRulesOnFixture,
  type RuleRunOptions,
} from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: "Pass" | "Fail" | "Skip" | "Warning",
  message: RegExp,
  /** What the user fills in for the check. */
  config?: RuleRunOptions["config"],
];

/** The fixture's `capped` switches replay two events at most. */
const EVENTS_5 = {
  eventName: FIXTURE_EVENT_NAME,
  replayLimit: 2,
  waitForEventMs: 1_500,
  trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
} as const;
const WITH_LIMIT = { checkInputs: { "events-5": EVENTS_5 } };

const ROWS: Row[] = [
  ["events-1", "P1", "?eventsSchema=add-field", "Pass", /next event/],
  ["events-1", "F1", "?eventsSchema=add-field-terminate", "Fail", /-32026/],
  ["events-1", "S2", "", "Skip", /did not change/],
  ["events-2", "P1", "", "Pass", /heartbeat arrived/],
  ["events-2", "F1", "?eventsStream=no-heartbeat", "Fail", /no message for/],
  ["events-2", "F2", "?eventsStream=comment-heartbeat", "Fail", /SSE comments/],
  [
    "events-3",
    "P1",
    "?eventsCaller=trusted",
    "Pass",
    /events\/poll, events\/stream, events\/subscribe$/,
  ],
  ["events-3", "F1", "?eventsCursor=absent-replays", "Fail", /old events/],
  [
    "events-3",
    "S2",
    "?eventsCaller=trusted&eventsReplay=none",
    "Skip",
    /no replay/,
  ],
  [
    "events-4",
    "P1",
    "?eventsCaller=trusted",
    "Pass",
    /events\/poll, events\/stream, events\/subscribe$/,
  ],
  ["events-4", "F1", "?eventsCursor=absent-rejected", "Fail", /refuses/],
  [
    "events-5",
    "P1",
    "?eventsCaller=trusted&eventsReplay=capped",
    "Pass",
    /events\/poll left out .*events\/subscribe left out/,
    WITH_LIMIT,
  ],
  [
    "events-5",
    "F1",
    "?eventsCaller=trusted&eventsReplay=capped-silent",
    "Fail",
    /events\/poll .*said truncated: false; events\/subscribe .*said truncated: false/,
    WITH_LIMIT,
  ],
  [
    "events-5",
    "S2",
    "?eventsCaller=trusted",
    "Skip",
    /events\/poll returned every event .*events\/subscribe returned every event/,
    WITH_LIMIT,
  ],
  ["events-5", "S3", "?eventsReplay=capped", "Skip", /no replay limit/],
  [
    "events-5",
    "S4",
    "?eventsReplay=capped",
    "Skip",
    /no event with a trigger was picked/,
    { replayLimit: 2 },
  ],
  [
    "events-5",
    "S5",
    "?eventsCaller=trusted&eventsReplay=none",
    "Skip",
    /no replay/,
    WITH_LIMIT,
  ],
  ...([1, 2, 3, 4, 5] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

/** A server, or a proxy before it, that drops a stream after one message. */
const dropStreams = async (request: Request) => {
  const body = await request.clone().text();
  const response = await fetch(request);
  if (!body.includes('"method":"events/stream"')) return response;
  const reader = response.body!.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  return new Response(value, response);
};

describe.concurrent("batch 1 of the Events rule checks", () => {
  it.each(ROWS)(
    "%s %s: %s is a %s",
    async (id, _row, query, expected, message, config) => {
      const result = await runRulesOnFixture({
        query,
        // A new event at the wrong moment would leave events-5 without an answer.
        ...(id === "events-5" ? { events: { autoEmitMs: 0 } } : {}),
        config: { checkIds: [id], ...config },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(rubricStatus(check!)).toBe(expected);
      expect(result.cleanupErrors).toBeUndefined();
    },
    30_000
  );

  it.each([
    ["events-1", "Skip", /did not change/],
    ["events-2", "Warning", /ended before it was quiet/],
  ] as const)(
    "%s does not blame the server for a stream that was dropped",
    async (id, expected, message) => {
      const sent: WireRequest[] = [];
      const result = await runRulesOnFixture({
        connection: { baseFetch: recordingFetch(dropStreams, sent, () => id) },
        config: { checkIds: [id], waitForEventMs: 1_000 },
      });
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(rubricStatus(check!)).toBe(expected);
      const methods = sent.map(methodOf);
      expect(methods.filter((name) => name === "events/stream")).toHaveLength(
        1
      );
      // The stream paces events-1, so without it the check could list in a rush.
      const lists = methods.filter((name) => name === "events/list");
      expect(lists.length).toBeLessThan(10);
    }
  );

  it.each(["push", "webhook"] as const)(
    "events-3 fires the trigger when only the request with no cursor is refused (%s)",
    async (mode) => {
      const result = await runRulesOnFixture({
        query: "?eventsCaller=trusted",
        // Only the trigger publishes, so cursor: null shows nothing without it.
        events: { autoEmitMs: 0 },
        connection: answering(({ method, params }) =>
          ["events/stream", "events/subscribe"].includes(method ?? "") &&
          params?.cursor === undefined
            ? { error: { code: -32602, message: "InvalidParams" } }
            : undefined
        ),
        config: {
          checkIds: ["events-3"],
          deliveryModes: [mode],
          checkInputs: {
            "events-3": {
              eventName: FIXTURE_EVENT_NAME,
              waitForEventMs: 1_500,
              trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
            },
          },
        },
      });
      const [check] = result.checks;
      expect(check!.message).toMatch(/with no cursor is refused/);
      expect(rubricStatus(check!)).toBe("Fail");
    }
  );

  it("events-5 W2: a trigger that publishes nothing is a Warning", async () => {
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsReplay=capped",
      events: { autoEmitMs: 0 },
      config: {
        checkIds: ["events-5"],
        replayLimit: 2,
        runTimeoutSeconds: 1,
        waitForEventMs: 300,
        triggerEvent: async () => {},
      },
    });
    const [check] = result.checks;
    expect(rubricStatus(check!)).toBe("Warning");
    expect(result.timedOut).toBe(true);
    expect(check!.details).toMatchObject({ interruption: "interrupted" });
    // One round of triggers, then wait for the rest of the run.
    expect(result.triggers).toHaveLength(2);
  });

  it("events-5 judges a server whose limit is lower than the one given", async () => {
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsReplay=capped",
      // The check takes longer than one webhook subscription lives.
      events: { autoEmitMs: 0, ttlMs: 1_000 },
      config: {
        checkIds: ["events-5"],
        checkInputs: {
          "events-5": { ...EVENTS_5, replayLimit: 10, waitForEventMs: 500 },
        },
      },
    });
    const [check] = result.checks;
    expect(rubricStatus(check!)).toBe("Pass");
    // The server sends the two newest, so only those are not left out.
    const counts = [
      ...check!.message!.matchAll(/left out the (\d+) oldest of (\d+)/g),
    ].map(([, missing, all]) => Number(all) - Number(missing));
    expect(counts).toEqual([2, 2]);
  }, 20_000);

  it.each([
    ["the oldest webhook is", 0, 1],
    ["all the old webhooks are", 0, 3],
    // The replay brings the one that never came, so the cursor does move.
    ["the first webhook never came and the next is", 1, 1],
  ])(
    "events-5 does not Fail a server when %s only late",
    async (_what, missed, late) => {
      let watch: string | undefined;
      const sent: string[] = [];
      const result = await runRulesOnFixture({
        query: "?eventsCaller=trusted",
        checks: [{ ...events5, modes: ["webhook"] }],
        events: {
          autoEmitMs: 0,
          // A lost POST is sent again after the check. The first URL loses the
          // missed events, and the replay loses the late ones.
          retryDelaysMs: [60_000],
          deliveryFetch: async (input, init) => {
            const url = String(input);
            const { eventId } = JSON.parse(String(init?.body));
            watch ??= url;
            if (url === watch && eventId) sent.push(eventId);
            const lost =
              url === watch
                ? sent.slice(0, missed)
                : sent.slice(missed, missed + late);
            return lost.includes(eventId)
              ? new Response(null, { status: 503 })
              : deliverToReceiver(input, init);
          },
        },
        config: { ...WITH_LIMIT, runTimeoutSeconds: 3 },
      });
      const [check] = result.checks;
      // If the initial delivery is missing we must still be waiting for it.
      expect(sent).toHaveLength(missed ? 2 : 3);
      expect(result.timedOut).toBe(true);
      expect(check!.details).toMatchObject({ interruption: "interrupted" });
      expect(rubricStatus(check!)).toBe("Warning");
    },
    20_000
  );

  it("events-5 goes past a limit of 100 without waiting for each event", async () => {
    const started = Date.now();
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted",
      config: {
        checkIds: ["events-5"],
        checkInputs: { "events-5": { ...EVENTS_5, replayLimit: 100 } },
      },
    });
    const [check] = result.checks;
    expect(check!.message).toMatch(/every event .*\(10\d\)/);
    expect(rubricStatus(check!)).toBe("Skip");
    expect(Date.now() - started).toBeLessThan(25_000);
  }, 30_000);

  it("skips every check on an older MCP version", async () => {
    const result = await runRulesOnFixture({ protocolVersion: "2025-11-25" });
    expect(result.checks.map((c) => [c.id, rubricStatus(c)])).toEqual(
      EVENTS_RULE_CHECKS.map(({ id }) => [id, "Skip"])
    );
  });

  it.each([
    ["login", {}],
    [
      "webhook receiver",
      { query: "?eventsCaller=trusted", withoutReceiver: true },
    ],
  ])(
    "events-3, events-4: is a Skip for webhook delivery to a run with no %s",
    async (_what, options) => {
      const { checks } = await runRulesOnFixture({
        ...options,
        config: {
          checkIds: ["events-3", "events-4"],
          deliveryModes: ["webhook"],
        },
      });
      expect(checks.map(rubricStatus)).toEqual(["Skip", "Skip"]);
    }
  );

  it("runs the whole batch against one URL", async () => {
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted",
      config: {
        checkIds: ["events-1", "events-2", "events-3", "events-4", "events-5"],
      },
    });
    expect(
      Object.fromEntries(result.checks.map((c) => [c.id, rubricStatus(c)]))
    ).toEqual({
      "events-1": "Skip",
      "events-2": "Pass",
      "events-3": "Pass",
      "events-4": "Pass",
      "events-5": "Skip",
    });
  }, 40_000);

  it("leaves the push-only checks out when their switch is off", async () => {
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted",
      checks: EVENTS_RULE_CHECKS.slice(0, 5),
      config: { pushAndShoulds: false },
    });
    expect(result.checks.map((c) => [c.id, rubricStatus(c)])).toEqual([
      ["events-3", "Pass"],
      ["events-4", "Pass"],
      ["events-5", "Skip"],
    ]);
    // A check with another mode is not held back, and still reads the stream.
    expect(result.checks[0]!.message).toContain("events/stream");
  }, 40_000);
});
