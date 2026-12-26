/** events-12 against `sdk/verification/Conformance/Events12.lean`. */
import { z } from "zod";
import { events12 } from "../../src/events-conformance/rules/events-12.js";
import { leanDeliveryStatus, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events12,
  leanDeliveryStatus({ lastError: z.union([z.string(), z.number()]) })
);
