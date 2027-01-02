/** events-11 against `sdk/verification/Conformance/Events11.lean`. */
import { z } from "zod";
import { events11 } from "../../src/events-conformance/rules/events-11.js";
import { LeanRefused, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events11,
  LeanRefused.extend({ next: z.enum(["arrived", "only-elsewhere", "none"]) })
);
