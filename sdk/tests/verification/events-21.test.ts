/** events-21 against `sdk/verification/Conformance/Events21.lean`. */
import { z } from "zod";
import { events21 } from "../../src/events-conformance/rules/events-21.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events21,
  z.strictObject({
    reply: LeanProbeReply,
    posts: z.array(
      z.strictObject({
        event: z.boolean(),
        header: z.enum(["missing", "same", "other", "no-id"]),
      })
    ),
  })
);
