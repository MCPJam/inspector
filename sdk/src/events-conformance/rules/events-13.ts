/**
 * events-13: `lastError` "MUST NOT include raw response bodies, headers or
 * status lines from the endpoint". Lean model:
 * `sdk/verification/Conformance/Events13.lean`.
 */
import {
  ANSWER_PARTS,
  gradeWithoutError,
  markerOf,
  statusAfterFailure,
  type AnswerPart,
} from "./delivery-status.js";
import type { EventsRuleCheck } from "./types.js";

export type Events13Observation =
  | { kind: "no-status" | "no-error" }
  | {
      kind: "error";
      /** The parts of the endpoint's answer found in `lastError`. */
      holds: AnswerPart[];
      /** The status line had its marker too. Only the message needs this. */
      markedStatusLine?: boolean;
    };

export const events13: EventsRuleCheck<Events13Observation> = {
  id: "events-13",
  title: "lastError does not repeat the webhook URL's answer",
  description:
    "After a webhook delivery fails, lastError must not include the body, headers or status line that the webhook URL answered with.",
  specLines: "597",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const status = await statusAfterFailure(ctx);
    if (status.kind !== "error") return status;
    const text = JSON.stringify(status.lastError);
    // Hosted receivers cannot set a reason phrase. A server may still copy
    // the HTTP status line for our 500, including an empty reason phrase.
    const copiedStatusLine =
      typeof status.lastError === "string" &&
      /^HTTP\/1\.[01] 500(?: [^\r\n]*)?$/m.test(status.lastError);
    return {
      kind: "error",
      holds: ANSWER_PARTS.filter(
        (part) =>
          text.includes(markerOf(part)) ||
          (part === "status line" && copiedStatusLine)
      ),
      markedStatusLine: ctx.receiver?.sendsStatusText === true,
    };
  },

  grade(status) {
    if (status.kind !== "error") return gradeWithoutError(status.kind);
    return status.holds.length === 0
      ? {
          verdict: "passed",
          message: `lastError holds nothing of the endpoint's ${status.markedStatusLine ? "body, header or status line" : "body or header"}`,
        }
      : {
          verdict: "failed",
          message: `lastError holds text from the endpoint's ${status.holds.join(" and ")}`,
        };
  },
};
