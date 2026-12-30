/** events-19 against `sdk/verification/Conformance/Events19.lean`. */
import { z } from "zod";
import { events19 } from "../../src/events-conformance/rules/events-19.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events19,
  z.strictObject({
    reply: LeanProbeReply,
    missing: z.array(
      z.enum(["webhook-id", "webhook-timestamp", "webhook-signature"])
    ),
    delivered: z.boolean(),
  })
);
