/** events-5 against `sdk/verification/Conformance/Events5.lean`. */
import { z } from "zod";
import { events5 } from "../../src/events-conformance/rules/events-5.js";
import { replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events5,
  z.strictObject({
    limit: z.number().int().nullable(),
    trigger: z.boolean(),
    legs: z.array(
      z.strictObject({
        mode: z.enum(["poll", "webhook"]),
        replay: z.boolean(),
        answered: z.boolean(),
        returned: z.array(z.boolean()),
        truncated: z.boolean().nullable(),
      })
    ),
  })
);
