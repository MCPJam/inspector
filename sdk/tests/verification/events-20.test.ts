/** events-20 against `sdk/verification/Conformance/Events20.lean`. */
import { z } from "zod";
import { events20 } from "../../src/events-conformance/rules/events-20.js";
import { replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events20,
  z.strictObject({
    eventIdLength: z.number(),
    sameWebhookId: z.boolean(),
    containing: z.number(),
  })
);
