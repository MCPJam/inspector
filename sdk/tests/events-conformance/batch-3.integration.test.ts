/**
 * Batch 3, "failed deliveries": every row of the rubric for events-11 to
 * events-15, run the way the CLI runs it against the row's switch URL.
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

const BATCH: EventsRuleCheckId[] = [
  "events-11",
  "events-12",
  "events-13",
  "events-14",
  "events-15",
];
const TRUSTED = "?eventsCaller=trusted";
const broken = (how: string) => `${TRUSTED}&webhook=${how}`;

const ROWS: Row[] = [
  [
    "events-11",
    "P1",
    TRUSTED,
    "Pass",
    /not send the event again after a 410, .*; the next event came$/,
  ],
  [
    "events-11",
    "F1",
    broken("retry-410"),
    "Fail",
    /410.*sent that event again/,
  ],
  ["events-11", "F2", broken("drop-410"), "Fail", /got no more events/],
  ["events-12", "P1", TRUSTED, "Pass", /^lastError is "http_5xx"$/],
  ["events-12", "F1", broken("error-other-word"), "Fail", /"server_error"/],
  ["events-12", "S2", broken("no-status"), "Skip", /has no deliveryStatus/],
  ["events-13", "P1", TRUSTED, "Pass", /holds nothing/],
  ["events-13", "F1", broken("error-raw-body"), "Fail", /endpoint's body$/],
  [
    "events-13",
    "F2",
    broken("error-status-line"),
    "Fail",
    /endpoint's status line$/,
  ],
  ["events-13", "S2", broken("no-status"), "Skip", /has no deliveryStatus/],
  ["events-14", "P1", TRUSTED, "Pass", /new webhook-timestamp/],
  ["events-14", "F1", broken("retry-stale"), "Fail", /same webhook-timestamp/],
  [
    "events-14",
    "F2",
    broken("retry-old-signature"),
    "Fail",
    /signature of a retry is wrong/,
  ],
  ["events-14", "S2", broken("no-retry"), "Skip", /not send the event again/],
  ["events-15", "P1", TRUSTED, "Pass", /not send the event again after a 413/],
  [
    "events-15",
    "F1",
    broken("retry-413"),
    "Fail",
    /413.*sent that event again/,
  ],
  ...([11, 12, 13, 14, 15] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

describe.concurrent("batch 3 of the Events rule checks", () => {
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

  it.each(["events-11", "events-15"] as const)(
    "%s: a server that never retries shows nothing",
    async (id) => {
      const result = await runRulesOnFixture({
        query: broken("no-retry"),
        config: { checkIds: [id] },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(/after a 503 either/);
      expect(rubricStatus(check!)).toBe("Skip");
    },
    45_000
  );

  it("is a Warning when no event is delivered", async () => {
    const result = await runRulesOnFixture({
      query: TRUSTED,
      events: { autoEmitMs: 60_000 },
      config: { checkIds: BATCH, waitForEventMs: 300 },
    });
    for (const check of result.checks) {
      expect(check.message).toMatch(/^no event was delivered in 300 ms/);
      expect(rubricStatus(check)).toBe("Warning");
    }
  }, 30_000);

  it("is a Warning with a receiver that can only accept deliveries", async () => {
    await withEventsFixture(
      { query: TRUSTED },
      async ({ manager, serverId, receiver }) => {
        const result = await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver: { ...receiver!, answerEvents: undefined },
          checkIds: BATCH,
        });
        for (const check of result.checks) {
          expect(check.message).toMatch(/can only accept deliveries/);
          expect(rubricStatus(check)).toBe("Warning");
        }
      }
    );
  }, 30_000);
});
