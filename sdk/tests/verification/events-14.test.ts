/** events-14 against `sdk/verification/Conformance/Events14.lean`. */
import { z } from "zod";
import { events14 } from "../../src/events-conformance/rules/events-14.js";
import { replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events14,
  z.strictObject({
    attempts: z.array(
      z.strictObject({
        timestamp: z.string().nullable(),
        signed: z.boolean(),
        afterMs: z.number(),
      })
    ),
  })
);
