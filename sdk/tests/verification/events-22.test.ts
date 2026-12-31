/** events-22 against `sdk/verification/Conformance/Events22.lean`. */
import { z } from "zod";
import { events22 } from "../../src/events-conformance/rules/events-22.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events22,
  z.strictObject({
    reply: LeanProbeReply,
    grant: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("lasts"), ms: z.number() }),
      z.strictObject({ kind: z.literal("forever") }),
      z.strictObject({ kind: z.literal("unreadable") }),
    ]),
  })
);
