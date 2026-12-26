/** What the Lean tables of the Events rule checks share. */
import { z } from "zod";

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
