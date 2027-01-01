/** events-13 against `sdk/verification/Conformance/Events13.lean`. */
import { z } from "zod";
import { ANSWER_PARTS } from "../../src/events-conformance/rules/delivery-status.js";
import { events13 } from "../../src/events-conformance/rules/events-13.js";
import { leanDeliveryStatus, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events13,
  leanDeliveryStatus({ holds: z.array(z.enum(ANSWER_PARTS)) })
);
