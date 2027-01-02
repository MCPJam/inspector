/** events-15 against `sdk/verification/Conformance/Events15.lean`. */
import { events15 } from "../../src/events-conformance/rules/events-15.js";
import { LeanRefused, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(events15, LeanRefused);
