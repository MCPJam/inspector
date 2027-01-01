/** events-23 against `sdk/verification/Conformance/Events23.lean`. */
import { z } from "zod";
import { events23 } from "../../src/events-conformance/rules/events-23.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events23,
  z.strictObject({
    reply: LeanProbeReply,
    largest: z.number().nullable(),
    tooLarge: z.boolean(),
  })
);
