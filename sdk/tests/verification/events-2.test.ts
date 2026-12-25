/** events-2 against `sdk/verification/Conformance/Events2.lean`. */
import { z } from "zod";
import { events2 } from "../../src/events-conformance/rules/events-2.js";
import { replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events2,
  z.strictObject({
    opened: z.boolean(),
    grantMs: z.number().nullable(),
    heartbeat: z.boolean(),
    silentMs: z.number(),
  })
);
