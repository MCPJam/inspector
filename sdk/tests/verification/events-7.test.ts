/** events-7 against `sdk/verification/Conformance/Events7.lean`. */
import { z } from "zod";
import { events7 } from "../../src/events-conformance/rules/events-7.js";
import { replayRuleTable } from "./events-rule-table.js";

const Grant = z.enum(["date", "null", "other", "no-grant"]);

replayRuleTable(events7, z.strictObject({ suggested: Grant, omitted: Grant }));
