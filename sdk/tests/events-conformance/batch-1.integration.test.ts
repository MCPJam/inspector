/**
 * Batch 1, "streams and cursors": every row of the rubric for events-1 to
 * events-5, run the way the CLI runs it against the row's switch URL.
 */
import { describe, expect, it } from "vitest";
import {
  EVENTS_RULE_CHECKS,
  type EventsRuleCheckId,
} from "../../src/events-conformance/rule-checks.js";
import { rubricStatus, runRulesOnFixture } from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: "Pass" | "Fail" | "Skip" | "Warning",
  message: RegExp,
];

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
    "?eventsReplay=capped",
    "Pass",
    /events\/poll left out .*events\/stream left out/,
  ],
  [
    "events-5",
    "F1",
    "?eventsReplay=capped-silent",
    "Fail",
    /events\/poll .*said truncated: false; events\/stream .*sent no truncated/,
  ],
  ["events-5", "S2", "", "Skip", /every event/],
  ...([1, 2, 3, 4, 5] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

describe.concurrent("batch 1 of the Events rule checks", () => {
  it.each(ROWS)(
    "%s %s: %s is a %s",
    async (id, _row, query, expected, message) => {
      const result = await runRulesOnFixture({
        query,
        config: { checkIds: [id] },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(rubricStatus(check!)).toBe(expected);
      expect(result.cleanupErrors).toBeUndefined();
    },
    30_000
  );

  it("skips every check on an older MCP version", async () => {
    const result = await runRulesOnFixture({ protocolVersion: "2025-11-25" });
    expect(result.checks.map(rubricStatus)).toEqual(
      result.checks.map(() => "Skip")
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
