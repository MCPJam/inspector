/**
 * The SHOULD batch: every case of events-22 and events-23, run the way the CLI
 * runs it against the case's switch URL. A broken SHOULD is a Warning, with the
 * status `warned`; a check that could not run is a Warning too, but `skipped`.
 */
import { describe, expect, it } from "vitest";
import type { EventsRuleCheckId } from "../../src/events-conformance/rule-checks.js";
import type { EventsCheckStatus } from "../../src/events-conformance/types.js";
import { runRulesOnFixture } from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: EventsCheckStatus,
  message: RegExp,
];

const BATCH: EventsRuleCheckId[] = ["events-22", "events-23"];
const TRUSTED = "?eventsCaller=trusted";
const LONG_GRANT = `${TRUSTED}&eventsSubscribe=long-grant`;
const LARGE_BODY = `${TRUSTED}&webhook=large-body`;

const ROWS: Row[] = [
  ["events-22", "P1", TRUSTED, "passed", /granted about 60 min$/],
  [
    "events-22",
    "P2",
    `${TRUSTED}&eventsSubscribe=short-grant`,
    "passed",
    /granted about 1 min$/,
  ],
  ["events-22", "W1", LONG_GRANT, "warned", /granted about 1440 min$/],
  [
    "events-22",
    "W2",
    `${TRUSTED}&eventsSubscribe=null-grant`,
    "warned",
    /granted no expiry$/,
  ],
  ["events-23", "P1", TRUSTED, "passed", /^the largest event that arrived/],
  ["events-23", "W1", LARGE_BODY, "warned", /more than 262144 bytes$/],
  ...BATCH.flatMap((id): Row[] => [
    [id, "S1", "?off=events", "skipped", /does not declare/],
    [id, "W3", "?error=events/list", "skipped", /-32603/],
  ]),
];

describe.concurrent("the SHOULD batch of the Events rule checks", () => {
  it.each(ROWS)(
    "%s %s: %s is %s",
    async (id, _row, query, expected, message) => {
      const result = await runRulesOnFixture({
        query,
        config: { checkIds: [id] },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(check!.status).toBe(expected);
      expect(check!.strength).toBe("SHOULD");
      expect(result.cleanupErrors).toBeUndefined();
    },
    45_000
  );

  // Each switch breaks one rule, and a broken SHOULD never fails a run.
  it.each([
    [LONG_GRANT, "events-22"],
    [LARGE_BODY, "events-23"],
  ])(
    "%s warns only for %s and does not fail the run",
    async (query, id) => {
      const result = await runRulesOnFixture({
        query,
        config: { checkIds: ["events-7", ...BATCH] },
      });
      const warned = result.checks.filter(({ status }) => status === "warned");
      expect(warned.map((check) => check.id)).toEqual([id]);
      expect(result.summary).toMatchObject({ passed: 2, failed: 0, warned: 1 });
      expect(result.outcome).toBe("passed");
    },
    45_000
  );

  it("cannot judge the body size when no event is delivered", async () => {
    const { checks } = await runRulesOnFixture({
      query: TRUSTED,
      events: { autoEmitMs: 60_000 },
      config: { checkIds: ["events-23"], runTimeoutSeconds: 1 },
    });
    expect(checks).toMatchObject([
      { status: "skipped", skipReason: "could-not-run" },
    ]);
  }, 30_000);
});
