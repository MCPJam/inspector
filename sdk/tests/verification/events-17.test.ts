/** events-17 against `sdk/verification/Conformance/Events17.lean`. */
import { z } from "zod";
import { events17 } from "../../src/events-conformance/rules/events-17.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events17,
  z.strictObject({
    reply: LeanProbeReply,
    challenged: z.boolean(),
    delivered: z.boolean(),
    published: z.boolean(),
  })
);
