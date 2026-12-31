/**
 * events-9: "Servers MUST reject `events/subscribe` with a non-`https`
 * `delivery.url` (`InvalidParams`)." Lean model:
 * `sdk/verification/Conformance/Events9.lean`.
 */
import type { EventsRuleCheck } from "./types.js";
import {
  controlProblem,
  gradeRefusal,
  INVALID_PARAMS,
  openCallback,
  probeRefusal,
  probeReply,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

export interface Events9Observation {
  /** The answer to the normal request, with the receiver's own URL. */
  control: ProbeReply;
  /** The answer to the same request with an `http://` callback URL. */
  probe: ProbeReply;
}

export const events9: EventsRuleCheck<Events9Observation> = {
  id: "events-9",
  title: "HTTP Webhook URL Rejected",
  description: `If the webhook URL uses plain HTTP instead of HTTPS, the server must reject the subscription with INVALID_PARAMS (${INVALID_PARAMS}).`,
  specLines: "622",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const control = probeReply(await subscribe(ctx, callback));
    if (control.kind !== "accepted") {
      return { control, probe: { kind: "unclear" } };
    }
    const url = callback.url.replace(/^https:/, "http:");
    const probe = await probeRefusal(INVALID_PARAMS, () =>
      subscribe(ctx, callback, { url })
    );
    return { control, probe };
  },

  grade: ({ control, probe }) =>
    controlProblem(control) ??
    gradeRefusal("a plain HTTP webhook URL", INVALID_PARAMS, probe),
};
