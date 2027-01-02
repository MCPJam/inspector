/**
 * events-4: "a receiver MUST NOT fail because [`cursor`] is missing". Lean
 * model: `sdk/verification/Conformance/Events4.lean`.
 */
import {
  comparableModes,
  compareCursor,
  methodsOf,
  type CursorCall,
  type CursorLeg,
} from "./cursor-probe.js";
import { combineGrades, METHOD_OF } from "./reading.js";
import type { EventsRuleCheck, RuleGrade } from "./types.js";

export interface Events4Observation {
  legs: CursorLeg<CursorCall["reply"]>[];
}

function gradeLeg({
  mode,
  control,
  probe,
}: Events4Observation["legs"][number]): RuleGrade {
  const method = METHOD_OF[mode];
  if (control !== "accepted") {
    return {
      verdict: "could-not-run",
      message:
        control === "refused"
          ? `${method} was refused even with cursor: null`
          : `${method} with cursor: null got no clear answer`,
    };
  }
  if (probe === "unclear") {
    return {
      verdict: "could-not-run",
      message: `${method} with no cursor got no clear answer`,
    };
  }
  return probe === "accepted"
    ? { verdict: "passed", message: `${method} accepts it` }
    : {
        verdict: "failed",
        message: `${method} refuses a request with no cursor, but accepts cursor: null`,
      };
}

export const events4: EventsRuleCheck<Events4Observation> = {
  id: "events-4",
  title: "Missing Cursor Accepted",
  description:
    "If the server accepts a request with `cursor: null`, it must also accept the same request without the `cursor` field.",
  specLines: "680",
  modes: ["poll", "push", "webhook"],
  usesReceiver: true,

  async observe(ctx) {
    const legs: Events4Observation["legs"] = [];
    for (const mode of comparableModes(ctx)) {
      const { control, probe } = await compareCursor(ctx, mode);
      legs.push({ mode, control: control.reply, probe: probe.reply });
    }
    return { legs };
  },

  grade({ legs }) {
    const grade = combineGrades(legs.map(gradeLeg));
    if (grade.verdict !== "passed") return grade;
    const accepting = legs.filter((leg) => gradeLeg(leg).verdict === "passed");
    return {
      verdict: "passed",
      message: `accepted with no cursor: ${methodsOf(accepting)}`,
    };
  },
};
