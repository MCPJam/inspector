/** events-4 against `sdk/verification/Conformance/Events4.lean`. */
import { z } from "zod";
import { events4 } from "../../src/events-conformance/rules/events-4.js";
import { leanCursorLegs, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events4,
  leanCursorLegs(z.enum(["accepted", "refused", "unclear"]))
);
