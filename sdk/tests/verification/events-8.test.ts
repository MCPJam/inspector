/** events-8 against `sdk/verification/Conformance/Events8.lean`. */
import { z } from "zod";
import { events8 } from "../../src/events-conformance/rules/events-8.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events8,
  z.strictObject({
    valid: z.boolean(),
    subscribe: LeanProbeReply,
    unsubscribe: LeanProbeReply,
  })
);
