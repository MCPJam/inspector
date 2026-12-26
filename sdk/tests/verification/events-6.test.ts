/** events-6 against `sdk/verification/Conformance/Events6.lean`. */
import { z } from "zod";
import {
  events6,
  SECRETS,
  type SecretKind,
} from "../../src/events-conformance/rules/events-6.js";
import { LeanProbeReply, replayRuleTable } from "./events-rule-table.js";

replayRuleTable(
  events6,
  z.strictObject({
    control: LeanProbeReply,
    probes: z.array(
      z.strictObject({
        secret: z.enum(Object.keys(SECRETS) as SecretKind[]),
        reply: LeanProbeReply,
      })
    ),
  })
);
