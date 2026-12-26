/** What the Lean tables of the Events rule checks share. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EVENTS_RULE_CHECKS } from "../../src/events-conformance/rule-checks.js";
import type { EventsRuleCheck } from "../../src/events-conformance/rules/types.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

/** `Setup.json` in `sdk/verification/Conformance/EventsSetup.lean`. */
export const LeanRuleSetup = z.strictObject({
  protocolVersion: z.string().nullable(),
  declared: z.boolean(),
  list: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("ok") }),
    z.strictObject({ kind: z.literal("error"), code: z.number().nullable() }),
    z.strictObject({ kind: z.literal("not-called") }),
  ]),
  modeOffered: z.boolean(),
});

export const LeanMode = z.enum(["poll", "push", "webhook"]);

/** `Request.json` in `sdk/verification/Conformance/EventsCursorProbe.lean`. */
const LeanRequest = z.strictObject({
  method: z.string(),
  params: z.array(z.string()),
  cursor: z.enum(["absent", "null"]),
});

/** `probesField` there: the two requests of each delivery mode. */
export const LeanCursorProbes = z
  .array(
    z.strictObject({
      mode: LeanMode,
      control: LeanRequest,
      probe: LeanRequest,
    })
  )
  .length(3);

/** `Reply.json` in `sdk/verification/Conformance/EventsWebhookProbe.lean`. */
export const LeanProbeReply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted") }),
  z.strictObject({ kind: z.literal("refused"), code: z.number() }),
  z.strictObject({ kind: z.literal("unclear") }),
]);

/** `probesField` there: every request a check sends, in order. */
export const LeanWebhookProbes = z
  .array(
    z.strictObject({
      method: z.enum(["events/subscribe", "events/unsubscribe"]),
      login: z.boolean(),
      scheme: z.enum(["https", "http"]),
      secret: z
        .strictObject({
          hasPrefix: z.boolean(),
          isBase64: z.boolean(),
          bytes: z.number(),
        })
        .nullable(),
    })
  )
  .min(2);

/** `Refused.fields` in `sdk/verification/Conformance/EventsFailedDelivery.lean`. */
export const LeanRefused = z.strictObject({
  resent: z.boolean(),
  retriesOthers: z.boolean(),
});

/** `Status.json` in `sdk/verification/Conformance/EventsDeliveryStatus.lean`. */
export const leanDeliveryStatus = <Shape extends z.ZodRawShape>(error: Shape) =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("no-status") }),
    z.strictObject({ kind: z.literal("no-error") }),
    z.strictObject({ kind: z.literal("error"), ...error }),
  ]);

/** `Code.wire` in `sdk/verification/Conformance/EventsRedirect.lean`. */
export const LeanRedirectCode = z.union([z.literal(302), z.literal(307)]);

/** One comparison of the two requests, with the answers a table grades. */
export const leanCursorLegs = <T extends z.ZodType>(answer: T) =>
  z.strictObject({
    legs: z.array(
      z.strictObject({ mode: LeanMode, control: answer, probe: answer })
    ),
  });

/**
 * Replay a rule's Lean-checked table through its check's own `grade`: the test
 * that fails when TypeScript and Lean disagree on a verdict.
 */
export function replayRuleTable<Observation>(
  check: EventsRuleCheck<Observation>,
  observation: z.ZodType<Observation>
): void {
  const table = loadFixtureTable(
    `${check.id}.json`,
    z.object({
      ...tableHeader,
      /** Only a table for a SHOULD has it. */
      strength: z.literal("SHOULD").optional(),
      fixtures: z
        .array(
          z.strictObject({ id: z.string(), observation, expected: Verdict })
        )
        .min(1),
    })
  );
  describe(`${check.id} replays the Lean-checked table`, () => {
    it("is the check a run uses, for the line the model quotes", () => {
      expect(EVENTS_RULE_CHECKS).toContain(check);
      expect(table.check).toBe(check.id);
      expect(check.strength).toBe(table.strength);
      expect(
        table.rules.some(({ lines }) => lines.split("-")[0] === check.specLines)
      ).toBe(true);
    });

    for (const { id, observation, expected } of table.fixtures) {
      it(id, () => {
        const grade = check.grade(observation);
        expect(grade.verdict).toBe(expected);
        expect(grade.message).not.toBe("");
      });
    }
  });
}
