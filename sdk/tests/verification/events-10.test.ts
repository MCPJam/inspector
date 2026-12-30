/** events-10 against `sdk/verification/Conformance/Events10.lean`. */
import { z } from "zod";
import { events10 } from "../../src/events-conformance/rules/events-10.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events10,
  z.strictObject({
    answers: z
      .strictObject({ allowed: LeanProbeReply, offLimits: LeanProbeReply })
      .nullable(),
  })
);
