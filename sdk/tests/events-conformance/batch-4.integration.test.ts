/**
 * Batch 4, "callback safety": every row of the rubric for events-16 to
 * events-18, run the way the CLI runs it against the row's switch URL.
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

const TRUSTED = "?eventsCaller=trusted";
const broken = (how: string) => `${TRUSTED}&webhook=${how}`;

const ROWS: Row[] = [
  ["events-16", "P1", TRUSTED, "Pass", /did not follow the 302 and 307/],
  [
    "events-16",
    "F1",
    broken("follow-redirect"),
    "Fail",
    /an event with a 302 .*; .* an event with a 307 /,
  ],
  ["events-17", "P1", TRUSTED, "Pass", /got no event, while a confirmed one/],
  ["events-17", "F1", broken("ignore-challenge"), "Fail", /sent it an event$/],
  ["events-17", "S2", broken("no-challenge"), "Skip", /sent no challenge/],
  ["events-18", "P1", TRUSTED, "Pass", /did not follow the 302 and 307/],
  [
    "events-18",
    "F1",
    broken("follow-challenge-redirect"),
    "Fail",
    /the challenge with a 302 .*; .* the challenge with a 307 /,
  ],
  ["events-18", "S2", broken("no-challenge"), "Skip", /^[^;]*no challenge$/],
  ...([16, 17, 18] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

describe.concurrent("batch 4 of the Events rule checks", () => {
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
    ["follow-redirect", "events-18"],
    ["follow-challenge-redirect", "events-16"],
    ["ignore-challenge", "events-18"],
    ["no-challenge", "events-16"],
  ] as const)(
    "webhook=%s does not fail %s",
    async (how, id) => {
      const result = await runRulesOnFixture({
        query: broken(how),
        config: { checkIds: [id] },
      });
      expect(rubricStatus(result.checks[0]!)).not.toBe("Fail");
    },
    45_000
  );

  it("is a Warning when no event is delivered", async () => {
    const result = await runRulesOnFixture({
      query: TRUSTED,
      events: { autoEmitMs: 60_000 },
      config: { checkIds: ["events-16", "events-17"], waitForEventMs: 300 },
    });
    expect(result.checks).toHaveLength(2);
    for (const check of result.checks) {
      expect(check.message).toMatch(/no event was delivered/);
      expect(rubricStatus(check)).toBe("Warning");
    }
  }, 30_000);

  it("is a Warning with a receiver that cannot redirect", async () => {
    await withEventsFixture(
      { query: TRUSTED },
      async ({ manager, serverId, receiver }) => {
        const result = await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver: { ...receiver!, trapUrl: undefined },
          checkIds: ["events-16", "events-18"],
        });
        expect(result.checks).toHaveLength(2);
        for (const check of result.checks) {
          expect(check.message).toMatch(/receiver cannot do that/);
          expect(rubricStatus(check)).toBe("Warning");
        }
      }
    );
  }, 30_000);
});
