/** events-16 against `sdk/verification/Conformance/Events16.lean`. */
import { z } from "zod";
import { events16 } from "../../src/events-conformance/rules/events-16.js";
import { LeanRedirectCode, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events16,
  z.strictObject({
    legs: z.array(
      z.strictObject({ code: LeanRedirectCode, followed: z.boolean() })
    ),
  })
);
