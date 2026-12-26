/** events-9 against `sdk/verification/Conformance/Events9.lean`. */
import { z } from "zod";
import { events9 } from "../../src/events-conformance/rules/events-9.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events9,
  z.strictObject({
    scheme: z.enum(["https", "http"]),
    control: LeanProbeReply,
    probe: LeanProbeReply,
  })
);
