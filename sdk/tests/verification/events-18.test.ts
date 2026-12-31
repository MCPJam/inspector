/** events-18 against `sdk/verification/Conformance/Events18.lean`. */
import { z } from "zod";
import { events18 } from "../../src/events-conformance/rules/events-18.js";
import {
  LeanProbeReply,
  LeanRedirectCode,
  replayRuleTable,
} from "./events-rule-table.js";

replayRuleTable(
  events18,
  z.strictObject({
    legs: z.array(
      z.strictObject({
        code: LeanRedirectCode,
        challenged: z.boolean(),
        followed: z.boolean(),
        reply: LeanProbeReply,
      })
    ),
  })
);
