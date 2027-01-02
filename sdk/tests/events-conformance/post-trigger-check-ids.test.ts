/**
 * The checks that can use a POST URL trigger, as mcpjam-backend lists them.
 *
 * Hosted Inspector saves such a trigger in the backend before a run, and
 * `convex/conformancePostsNode.ts` there refuses a check it does not list, so
 * the run never starts. The backend cannot read this catalog. Both repos test
 * against the same fixture instead.
 */
import { expect, it } from "vitest";
import fixture from "../fixtures/events-post-trigger-check-ids.json" with { type: "json" };
import { EVENTS_RULE_CHECK_CATALOG } from "../../src/events-conformance/rule-checks.js";

it("the trigger checks are the ones mcpjam-backend can save a POST for (if not, change the fixture and the backend's list too)", () => {
  expect(
    EVENTS_RULE_CHECK_CATALOG.filter((check) => check.usesTrigger).map(
      ({ id }) => id
    )
  ).toEqual(fixture.checkIds);
});
