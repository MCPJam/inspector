/**
 * Batch 5, "delivery headers": every row of the rubric for events-19 to
 * events-21, run the way the CLI runs it against the row's switch URL.
 */
import { describe, expect, it } from "vitest";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import type { EventsRuleCheckId } from "../../src/events-conformance/rule-checks.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import {
  rubricStatus,
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: "Pass" | "Fail" | "Skip" | "Warning",
  message: RegExp,
];

const BATCH: EventsRuleCheckId[] = ["events-19", "events-20", "events-21"];
const TRUSTED = "?eventsCaller=trusted";
const broken = (how: string) => `${TRUSTED}&webhook=${how}`;

const ROWS: Row[] = [
  ["events-19", "P1", TRUSTED, "Pass", /^every request to the webhook URL has/],
  [
    "events-19",
    "F1",
    broken("no-signature"),
    "Fail",
    /^a request to the webhook URL has no webhook-signature$/,
  ],
  ["events-20", "P1", TRUSTED, "Pass", /two webhook-id values, and neither/],
  [
    "events-20",
    "F1",
    broken("id-from-event"),
    "Fail",
    /same webhook-id, which holds the eventId$/,
  ],
  ["events-20", "F2", broken("id-event-hash"), "Fail", /same webhook-id$/],
  [
    "events-20",
    "F3",
    broken("id-event-changed"),
    "Fail",
    /^the webhook-id holds the eventId$/,
  ],
  ["events-21", "P1", TRUSTED, "Pass", /^every request to the webhook URL has/],
  [
    "events-21",
    "F1",
    broken("no-subscription-id"),
    "Fail",
    /has no X-MCP-Subscription-Id$/,
  ],
  [
    "events-21",
    "F2",
    broken("wrong-subscription-id"),
    "Fail",
    /not the id that events\/subscribe gave$/,
  ],
  ...([19, 20, 21] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

describe.concurrent("batch 5 of the Events rule checks", () => {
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
    45_000
  );

  // Each switch breaks one rule: its URL must not fail another check.
  it.each([
    ["no-signature", "events-19"],
    ["id-from-event", "events-20"],
    ["id-event-hash", "events-20"],
    ["id-event-changed", "events-20"],
    ["no-subscription-id", "events-21"],
    ["wrong-subscription-id", "events-21"],
  ])(
    "webhook=%s fails only %s",
    async (how, id) => {
      const { checks } = await runRulesOnFixture({
        query: broken(how),
        config: { checkIds: BATCH },
      });
      const failed = checks.filter((check) => rubricStatus(check) === "Fail");
      expect(failed.map((check) => check.id)).toEqual([id]);
    },
    45_000
  );

  it("is a Warning when no event is delivered", async () => {
    const result = await runRulesOnFixture({
      query: TRUSTED,
      events: { autoEmitMs: 60_000 },
      config: { checkIds: BATCH, waitForEventMs: 300 },
    });
    expect(result.checks).toHaveLength(BATCH.length);
    for (const check of result.checks) {
      expect(check.message).toMatch(/no event was delivered/);
      expect(rubricStatus(check)).toBe("Warning");
    }
  }, 30_000);

  // The hosted receiver files a malformed timestamp under the same reason.
  it("does not call a header missing that the request had", async () => {
    await withEventsFixture(
      { query: TRUSTED },
      async ({ manager, serverId, receiver }) => {
        const refused = {
          reason: "missing_headers",
          at: 0,
          headerNames: ["webhook-id", "webhook-signature", "webhook-timestamp"],
        };
        const result = await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver: {
            ...receiver!,
            getObservations: () => [],
            getRejections: () => [refused],
          },
          checkIds: ["events-19"],
          waitForEventMs: 300,
        });
        expect(result.checks.map(rubricStatus)).toEqual(["Warning"]);
      }
    );
  }, 30_000);
});
